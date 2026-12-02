import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { runHealthAlerts, readHealthAlerts, detectHealthIssues, resetHealthSchemaCacheForTests, HEALTH_AGENT_ID, HEALTH_REPORTS_PER_HOUR, marketDataIssue, marketDataFallbackIssue, silentWebhookSources } from "../src/health-alerts.mjs";

const NOW = Date.parse("2026-11-06T09:30:00.000Z");
const H = 3600_000;

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE engine_parity_registry (engine TEXT, source_hash TEXT, implementation_hash TEXT, status TEXT, consecutive_matches INTEGER, revoked_at TEXT, updated_at TEXT)`);
  db.exec(`CREATE TABLE engine_parity_comparisons (engine TEXT, source_hash TEXT, implementation_hash TEXT, candle_key TEXT, result TEXT, detail TEXT, compared_at TEXT)`);
  db.exec(`CREATE TABLE agent_thread_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, run_id TEXT, step TEXT, status TEXT, ts TEXT, body_json TEXT)`);
  db.exec(`CREATE TABLE news_analyses (analysis_key TEXT, analyzed_at TEXT)`);
  const wrap = (sql, params = []) => ({
    bind: (...args) => wrap(sql, args.map((v) => (v === undefined ? null : v))),
    run: async () => { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) })
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}
const kv = (init = {}) => { const m = new Map(Object.entries(init)); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, String(v)); } }; };
const iso = (ms) => new Date(ms).toISOString();
function series(lastOpen, stepMs, n = 5) {
  return JSON.stringify({ candles: Array.from({ length: n }, (_, i) => { const o = lastOpen - (n - 1 - i) * stepMs; return { open_time: iso(o), close_time: iso(o + stepMs), close: 4000 }; }) });
}
function agents(outcome = "succeeded") {
  const calls = [];
  return { calls, whoami: async () => ({}), syscall: async (agentId, capability, report) => { calls.push({ agentId, capability, report }); return { outcome, result: { report: { report_id: "r" + calls.length } } }; } };
}
function env(overrides = {}) {
  return {
    DB: d1(), WEBHOOK_BUFFER: kv(),
    SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1h": series(NOW - 2 * H, H) }),
    TF_THREADS_ENABLED: "false", NEWS_DAILY_ENABLED: "false", WAR_ROOM_ENABLED: "false",
    ...overrides
  };
}

test.beforeEach(() => resetHealthSchemaCacheForTests());

test("detectors: a missing local H1 record is reported; retired parity_revoked and input_mismatch (TV-exit #7) stay silent; healthy state is quiet", async () => {
  const e = env();
  e.DB.raw.prepare("INSERT INTO engine_parity_registry VALUES ('prophet','a','b','revoked',4,?,?)").run(iso(NOW - 5 * H), iso(NOW - H));
  e.DB.raw.prepare("INSERT INTO engine_parity_registry VALUES ('prophet_m15','a','b','approved',34,NULL,?)").run(iso(NOW - H));
  e.DB.raw.prepare("INSERT INTO engine_parity_comparisons VALUES ('gmi','a','b','OANDA:XAUUSD:60:1','input_mismatch',?,?)").run(JSON.stringify({ mismatches: [{ field: "input:c" }, { field: "input:volume" }] }), iso(NOW - H));
  const issues = await detectHealthIssues(e, NOW);
  // Parity removal S5 (parity_revoked) and TV-exit #7 (input_mismatch) raise no alerts.
  assert.deepEqual(issues.map((i) => i.kind).sort(), ["h1_local_missing"]);

  const healthy = env();
  const lastClosed = JSON.parse(await healthy.SIGNAL_CACHE.get("market-data:v2:series:OANDA:XAUUSD|1h")).candles.at(-1);
  await healthy.WEBHOOK_BUFFER.put("localcalc-observed:OANDA:XAUUSD:60:" + Date.parse(lastClosed.open_time) + ":prophet", "{}");
  assert.deepEqual(await detectHealthIssues(healthy, NOW), []);
});

test("rooms without a conclusion, rate-limited calls, a stale News Daily and a stale War Room are detected when enabled", async () => {
  const e = env({ TF_THREADS_ENABLED: "true", NEWS_DAILY_ENABLED: "true", WAR_ROOM_ENABLED: "true" });
  await e.SIGNAL_CACHE.put("market-data:v2:series:OANDA:XAUUSD|5m", series(NOW - 10 * 60_000, 5 * 60_000));
  await e.WEBHOOK_BUFFER.put("localcalc-observed:OANDA:XAUUSD:60:" + (NOW - 2 * H) + ":prophet", "{}");
  for (let i = 0; i < 12; i++) e.DB.raw.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, status, ts, body_json) VALUES ('tf:H1','x','open:a','agent_failed',?,?)").run(iso(NOW - 10 * 60_000), JSON.stringify({ insight: "agent failed: 3021: rate limiting: inference request per min rate reached" }));
  e.DB.raw.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, status, ts, body_json) VALUES ('warroom:2026-11-06','2026-11-06T07:00:00.000Z','conclusion','ok',?, '{}')").run(iso(NOW - 2 * H));
  e.DB.raw.prepare("INSERT INTO news_analyses VALUES ('k', ?)").run(iso(NOW - H));
  const issues = await detectHealthIssues(e, NOW);
  const kinds = issues.map((i) => i.kind).sort();
  assert.deepEqual(kinds, ["model_rate_limited", "news_daily_stale", "room_unconcluded", "war_room_stale"]);
  assert.match(issues.find((i) => i.kind === "room_unconcluded").subject, /^The 1H War Room has no conclusion/, "rooms carry their SSOT name");
});

test("an alert opens once with one warning, stays quiet while it holds, and resolves with one info report", async () => {
  const ag = agents();
  const e = env({ AGENTS: ag });
  const issue = { key: "parity_revoked:prophet", kind: "parity_revoked", subject: "Parity revoked: prophet, 4 of 24 matches toward re-approval", detail: { engine: "prophet" } };
  const first = await runHealthAlerts(e, { now: NOW, detect: async () => [issue] });
  assert.equal(first.opened, 1);
  assert.equal(ag.calls.length, 1);
  assert.equal(ag.calls[0].agentId, HEALTH_AGENT_ID);
  assert.equal(ag.calls[0].capability, "reports.publish");
  assert.equal(ag.calls[0].report.severity, "warning");
  assert.equal(ag.calls[0].report.kind, "xauusd_digest");

  await runHealthAlerts(e, { now: NOW + 15 * 60_000, detect: async () => [issue] });
  assert.equal(ag.calls.length, 1, "no repeat while it holds");
  assert.equal((await readHealthAlerts(e.DB, { now: NOW })).open.length, 1);

  const gone = await runHealthAlerts(e, { now: NOW + 2 * H, detect: async () => [] });
  assert.equal(gone.resolved, 1);
  assert.equal(ag.calls.length, 2);
  assert.equal(ag.calls[1].report.severity, "info");
  assert.match(ag.calls[1].report.subject, /^Resolved: /);
  const read = await readHealthAlerts(e.DB, { now: NOW + 2 * H });
  assert.equal(read.open.length, 0);
  assert.equal(read.resolved_24h.length, 1);
  for (const c of ag.calls) assert.notEqual(c.report.severity, "critical");
});

test("one-shot alerts never reopen or send a resolution; the hourly report budget holds the rest for later", async () => {
  const ag = agents();
  const e = env({ AGENTS: ag });
  const many = Array.from({ length: 5 }, (_, i) => ({ key: `input_mismatch:gmi:k${i}`, kind: "input_mismatch", one_shot: true, subject: `bar ${i} differs`, detail: {} }));
  await runHealthAlerts(e, { now: NOW, detect: async () => many });
  assert.equal(ag.calls.length, HEALTH_REPORTS_PER_HOUR, "at most the hourly budget");
  await runHealthAlerts(e, { now: NOW + 2 * H, detect: async () => [] });
  assert.equal(ag.calls.length, HEALTH_REPORTS_PER_HOUR, "resolved one-shot alerts that were never reported stay unreported; reported ones send no resolution");
  await runHealthAlerts(e, { now: NOW + 3 * H, detect: async () => many });
  assert.equal((await readHealthAlerts(e.DB, { now: NOW + 3 * H })).open.length, 0, "a resolved one-shot alert does not reopen");
});

test("a denial is final and never retried; without the binding alerts are still kept for Nexus", async () => {
  const denied = agents("denied");
  const e = env({ AGENTS: denied });
  const issue = { key: "war_room_stale", kind: "war_room_stale", subject: "stale", detail: {} };
  await runHealthAlerts(e, { now: NOW, detect: async () => [issue] });
  await runHealthAlerts(e, { now: NOW + 15 * 60_000, detect: async () => [issue] });
  assert.equal(denied.calls.length, 1);

  resetHealthSchemaCacheForTests();
  const local = env();
  const r = await runHealthAlerts(local, { now: NOW, detect: async () => [issue] });
  assert.deepEqual(r.published, []);
  assert.equal((await readHealthAlerts(local.DB, { now: NOW })).open[0].kind, "war_room_stale");
});

test("the stale War Room check counts from the first bar after a market gap and dates an old meeting (production 2026-11-08 23:12)", async () => {
  // Friday's last 5m bar closed 22:00 UTC; the market reopened Sunday 23:00; it is 23:12.
  const now = Date.parse("2026-11-08T23:12:00Z");
  const friday = Array.from({ length: 6 }, (_, i) => { const o = Date.parse("2026-11-06T21:30:00Z") + i * 300_000; return { open_time: iso(o), close_time: iso(o + 300_000), close: 4000 }; });
  const sunday = Array.from({ length: 2 }, (_, i) => { const o = Date.parse("2026-11-08T23:00:00Z") + i * 300_000; return { open_time: iso(o), close_time: iso(o + 300_000), close: 4000 }; });
  const e = env({ WAR_ROOM_ENABLED: "true", SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|5m": JSON.stringify({ candles: [...friday, ...sunday] }) }) });
  e.DB.raw.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, status, ts, body_json) VALUES ('warroom:x', '2026-11-06T22:00:00.000Z', 'conclusion', 'ok', '1', '{}')").run();
  assert.ok(!(await detectHealthIssues(e, now)).some((i) => i.kind === "war_room_stale"), "12 minutes into the new session: not stale");
  const later = Date.parse("2026-11-09T00:00:00Z");
  const more = [...friday, ...sunday, ...Array.from({ length: 10 }, (_, i) => { const o = Date.parse("2026-11-08T23:10:00Z") + i * 300_000; return { open_time: iso(o), close_time: iso(o + 300_000), close: 4000 }; })];
  const e2 = env({ WAR_ROOM_ENABLED: "true", SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|5m": JSON.stringify({ candles: more }) }) });
  e2.DB.raw.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, status, ts, body_json) VALUES ('warroom:x', '2026-11-06T22:00:00.000Z', 'conclusion', 'ok', '1', '{}')").run();
  const stale = (await detectHealthIssues(e2, later)).find((i) => i.kind === "war_room_stale");
  assert.match(stale.subject, /has not met since 2026-11-06 22:00 UTC/);
});

test("market_data_stale reports stopped 5m bars and broker staleness without calling retired TradingView gateway", async () => {
  const at = Date.parse("2026-11-11T14:30:00.000Z"); // Wednesday, market open
  const M5 = 5 * 60_000;
  let asked = 0;
  const gateway = { gatewayStatus: async () => { asked++; return {}; } };
  const stale = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1h": series(at - 2 * H, H), "market-data:v2:series:OANDA:XAUUSD|5m": series(Date.parse("2026-11-11T12:55:00.000Z"), M5) }), NEWS_INGESTION: gateway });
  const issue = await marketDataIssue(stale, at);
  assert.equal(asked, 0);
  assert.equal(issue.kind, "market_data_stale");
  assert.equal(issue.detail.gateway, null);
  assert.match(issue.subject, /^Market data stopped: the last XAUUSD 5m bar closed 13:00 UTC\. Rooms/);
  assert.doesNotMatch(issue.subject, /MT5 fallback/, "no fallback running: nothing said about it");
  // The MT5 fallback stalled as well (2026-11-27: the terminal's account changed): the alert says the broker's bars stopped too.
  const m1 = (lastSec) => JSON.stringify({ fallback: { since_sec: lastSec - 3600, source: "mt5:anybroker-demo:XAUUSD.M" }, candles: [{ time: lastSec }] });
  const stalled = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1h": series(at - 2 * H, H), "market-data:v2:series:OANDA:XAUUSD|5m": series(Date.parse("2026-11-11T12:55:00.000Z"), M5), "market-data:v2:series:OANDA:XAUUSD|1m": m1(Date.parse("2026-11-11T13:13:00.000Z") / 1000) }), NEWS_INGESTION: gateway });
  assert.match((await marketDataIssue(stalled, at)).subject, / The MT5 fallback has no new broker bars either: the last anybroker-demo XAUUSD\.M bar opened 13:13 UTC\./);
  const flowing = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1h": series(at - 2 * H, H), "market-data:v2:series:OANDA:XAUUSD|5m": series(Date.parse("2026-11-11T12:55:00.000Z"), M5), "market-data:v2:series:OANDA:XAUUSD|1m": m1(at / 1000 - 120) }), NEWS_INGESTION: gateway });
  assert.doesNotMatch((await marketDataIssue(flowing, at)).subject, /MT5 fallback/, "fallback bars still arriving: not blamed");
  const r = await runHealthAlerts(stale, { now: at });
  assert.ok(r.opened_alerts.some((a) => a.kind === "market_data_stale" && /^Market data stopped/.test(a.subject)), "the sweep sends this one to Telegram");

  const fresh = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1h": series(at - 2 * H, H), "market-data:v2:series:OANDA:XAUUSD|5m": series(at - 2 * M5, M5) }), DB: stale.DB });
  assert.equal(await marketDataIssue(fresh, at), null);
  const back = await runHealthAlerts(fresh, { now: at + M5 });
  assert.ok(back.resolved_alerts.some((a) => a.kind === "market_data_stale"), "and the resolution");

  const noGateway = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|5m": series(Date.parse("2026-11-11T12:55:00.000Z"), M5) }) });
  assert.match((await marketDataIssue(noGateway, at)).subject, /closed 13:00 UTC\. Rooms/, "without the gateway it still says the data stopped");
  assert.equal(await marketDataIssue(env(), at), null, "no 5m series is no market-data lane");
  assert.equal(await marketDataIssue(stale, Date.parse("2026-11-14T10:00:00.000Z")), null, "Saturday: the market is closed");
  assert.equal(await marketDataIssue(stale, Date.parse("2026-11-11T21:40:00.000Z")), null, "the daily break");
  assert.equal(await marketDataIssue(stale, Date.parse("2026-11-11T23:10:00.000Z")), null, "within 30 minutes after the break");
});

test("the MT5 fallback is an alert while the 1m series holds the broker's bars, and resolves when TradingView heals it", async () => {
  const at = Date.parse("2026-11-11T14:30:00.000Z");
  const since = Date.parse("2026-11-11T13:01:00.000Z") / 1000;
  const m1 = (fallback) => JSON.stringify({ candles: [], ...(fallback ? { fallback: { since_sec: since, source: "mt5:anybroker-demo:XAUUSD.M" } } : {}) });
  const on = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1m": m1(true) }) });
  const issue = await marketDataFallbackIssue(on);
  assert.equal(issue.kind, "market_data_fallback");
  assert.match(issue.subject, /^Market data from the broker's MT5 bars \(anybroker-demo XAUUSD\.M\) since 2026-11-11 13:01 UTC: /);
  assert.doesNotMatch(issue.subject, /\d{4}\.\d/, "no price");
  const r = await runHealthAlerts(on, { now: at });
  assert.ok(r.opened_alerts.some((a) => a.kind === "market_data_fallback"));
  const healed = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1m": m1(false) }), DB: on.DB });
  assert.equal(await marketDataFallbackIssue(healed), null);
  assert.ok((await runHealthAlerts(healed, { now: at + 60_000 })).resolved_alerts.some((a) => a.kind === "market_data_fallback"));
});

test("the fallback alert reads pull adapter status from KV without calling retired TradingView gateway", async () => {
  const now = Date.parse("2026-11-16T23:56:54Z");
  const since = Date.parse("2026-11-16T23:45:00Z") / 1000;
  const m1 = JSON.stringify({ candles: [], fallback: { since_sec: since, source: "mt5:otherbroker-server demo:GOLD" } });
  const at = (pull) => env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1m": m1, ...(pull ? { "market-data:v2:last-refresh": JSON.stringify(pull) } : {}) }) });
  const quota = await marketDataFallbackIssue(at({ status: "mcp_quota_cooldown_active" }), now);
  assert.match(quota.subject, /the TradingView quota is used up/);
  const outage = await marketDataFallbackIssue(at({ status: "gateway_unavailable" }), now);
  assert.match(outage.subject, /: TradingView is down or not answering\. Rooms/);
  const answering = await marketDataFallbackIssue(at({ status: "ok" }), now);
  assert.match(answering.subject, /TradingView answers again; its bars are replacing the broker's/);
});

test("a TradingView alert that went silent while the others on its chart arrive is an alert (production 2026-11-13: Prophet R38 1H since 11-10)", async () => {
  const now = Date.parse("2026-11-13T09:56:00Z");
  const seen = [
    { source: "gmi_v12_70", tf: "60", last: "2026-11-13 09:00:15" },
    { source: "prophet_r37_ssot", tf: "60", last: "2026-11-13 09:00:15" },
    { source: "prophet_r38", tf: "60", last: "2026-11-10 07:00:01" },
    { source: "prophet_r38_hud", tf: "60", last: "2026-11-10 07:00:01" },
    { source: "gmi_v12_70", tf: "5", last: "2026-11-13 09:55:08" },
    { source: "prophet_r38", tf: "5", last: "2026-11-13 09:55:09" }
  ];
  const silent = silentWebhookSources(seen, now);
  assert.deepEqual(silent.map((s) => [s.source, s.tf]), [["prophet_r38", "60"], ["prophet_r38_hud", "60"]]);
  // Nothing while every alert on the chart is quiet (market closed, or an outage the other checks report).
  assert.deepEqual(silentWebhookSources(seen, Date.parse("2026-11-14T12:00:00Z")), []);
  // One bar late is not silent.
  assert.deepEqual(silentWebhookSources([{ source: "a", tf: "60", last: "2026-11-13 09:00:00" }, { source: "b", tf: "60", last: "2026-11-13 08:00:00" }], now), []);
  // Through the detector, from D1 webhook_sources.
  const db = d1();
  db.raw.exec("CREATE TABLE webhook_sources (id INTEGER PRIMARY KEY AUTOINCREMENT, candle_key TEXT, source TEXT, payload TEXT, received_at TEXT)");
  const raw = db.raw;
  for (const r of [["OANDA:XAUUSD:60:1794556800000", "gmi_v12_70", "2026-11-13 09:00:15"], ["OANDA:XAUUSD:60:1794276000000", "prophet_r38", "2026-11-10 07:00:01"]]) raw.prepare("INSERT INTO webhook_sources (candle_key, source, payload, received_at) VALUES (?, ?, '{}', ?)").run(...r);
  const issues = await detectHealthIssues({ DB: db, WEBHOOK_INGEST: "on" }, now);
  const w = issues.find((i) => i.kind === "webhook_silent");
  assert.equal((await detectHealthIssues({ DB: db }, now)).some((i) => i.kind === "webhook_silent"), false, "S3: retired webhooks are never reported silent");
  assert.equal(w?.key, "webhook_silent:prophet_r38:60");
  assert.match(w.subject, /Prophet R38 1H has sent nothing since 2026-11-10 07:00 UTC/);
});

test("TV-exit #2: dxy_anchor_stale once the five-pair dollar index's USDSEK factor has stood more than 5 trading days", async () => {
  const { dxyAnchorIssue, DXY_ANCHOR_STALE_DAYS } = await import("../src/health-alerts.mjs");
  assert.equal(DXY_ANCHOR_STALE_DAYS, 5);
  const native = Date.parse("2027-01-11T02:00:00Z") / 1000; // Monday's 02:00 bar, close 06:00
  const rec = (extra) => ({ SIGNAL_CACHE: { get: async (k) => (k === "market-data:v2:series:TVC:DXY|4h" ? JSON.stringify({ sek_anchor: { k: 1.1, native_time: native, method: "overlap" }, candles: [{ time: native + 4 * 3600, src: "mt5" }], ...extra }) : null) } });
  assert.equal(await dxyAnchorIssue(rec({}), Date.parse("2027-01-15T12:00:00Z")), null, "4.25 trading days: not yet");
  const issue = await dxyAnchorIssue(rec({}), Date.parse("2027-01-19T12:00:00Z")); // the next Tuesday: the weekend and daily breaks are not counted
  assert.equal(issue.key, "dxy_anchor_stale");
  assert.ok(issue.detail.trading_days > 5 && issue.detail.trading_days < 7, JSON.stringify(issue.detail));
  assert.doesNotMatch(issue.subject, /\d\.\d{2,}/, "no factor or price in the subject");
  assert.equal(await dxyAnchorIssue(rec({ candles: [{ time: native, src: undefined }] }), Date.parse("2027-01-25T12:00:00Z")), null, "not while the index is native");
  assert.equal(await dxyAnchorIssue(rec({ sek_anchor: null }), Date.parse("2027-01-25T12:00:00Z")), null);
});

// ---------------------------------------------------------------- TV-exit #6 (2026-11-28)
test("TV-exit #6: with MT5 the primary feed, the broker bars are no fallback alert; the stale alert names the broker feed, not TradingView", async () => {
  const since = Date.parse("2026-11-11T13:01:00.000Z") / 1000;
  const primary = JSON.stringify({ candles: [], fallback: { since_sec: since, source: "mt5:anybroker-demo:XAUUSD.M", primary: "mt5", feed: true } });
  let asked = 0;
  const e = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1m": primary }), NEWS_INGESTION: { gatewayStatus: async () => { asked++; return { cooldown_until: "2026-11-12T00:00:00.000Z", cooldown_reason: "provider_quota_exceeded" }; } } });
  assert.equal(await marketDataFallbackIssue(e), null, "the normal path under FEED_PRIMARY mt5");
  // The shadow/tradingview mark still alerts, without news or the USDT market cap waiting any more.
  const fb = await marketDataFallbackIssue(env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1m": JSON.stringify({ candles: [], fallback: { since_sec: since, source: "mt5:anybroker-demo:XAUUSD.M" } }) }) }));
  assert.match(fb.subject, /the 10-year yield waits\.$/);
  assert.doesNotMatch(fb.subject, /news|USDT/);
  // Market data stale under mt5: the TradingView gateway is not asked, not named.
  const stale = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1m": primary, "market-data:v2:series:OANDA:XAUUSD|5m": JSON.stringify({ candles: [{ close_time: "2026-11-11T12:00:00.000Z" }] }) }), NEWS_INGESTION: e.NEWS_INGESTION });
  const issue = await marketDataIssue(stale, Date.parse("2026-11-11T14:30:00.000Z"));
  assert.equal(issue.kind, "market_data_stale");
  assert.doesNotMatch(issue.subject, /TradingView/);
  assert.equal(asked, 0);
});

test("TV-exit #6: the caution while the broker's bars stand in names only the 10-year yield as stale", async () => {
  const { MT5_FALLBACK_CAUTION } = await import("../src/decision-engine.mjs");
  assert.match(MT5_FALLBACK_CAUTION, /the 10-year yield is stale\.$/);
  assert.doesNotMatch(MT5_FALLBACK_CAUTION, /news|USDT/);
});

test("TV-exit #6: usdt_series_stale when the CoinMarketCap-built 4h series stops while gold trades", async () => {
  const { usdtSeriesIssue, USDT_STALE_MS } = await import("../src/health-alerts.mjs");
  const now = Date.parse("2026-12-02T14:00:00Z"); // a Wednesday
  const series = (closeMs, src) => env({ SIGNAL_CACHE: kv({ "market-data:v2:series:CRYPTOCAP:USDT|4h": JSON.stringify({ candles: [{ time: closeMs / 1000 - 4 * 3600, close: 1, src }] }) }) });
  assert.equal(await usdtSeriesIssue(series(now - 5 * 3600_000, "cmc"), now), null, "one bar behind: fine");
  const issue = await usdtSeriesIssue(series(now - USDT_STALE_MS - 60_000, "cmc"), now);
  assert.equal(issue.kind, "usdt_series_stale");
  assert.match(issue.subject, /\(CoinMarketCap\)/);
  assert.doesNotMatch(issue.subject, /\d\.\d{3,}|\d{6,}/, "no market cap value");
  assert.equal(await usdtSeriesIssue(series(Date.parse("2026-12-05T20:00:00Z"), "cmc"), Date.parse("2026-12-06T12:00:00Z")), null, "not while gold is closed");
  assert.equal(await usdtSeriesIssue(env({ SIGNAL_CACHE: kv({}) }), now), null, "no series: nothing to watch");
});

test("TV-exit #6: calendar_value_missing for a high-impact USD release without its value after 3 hours, once per event", async () => {
  const { calendarValueIssues } = await import("../src/health-alerts.mjs");
  const { upsertReleases, resetEconSchemaCacheForTests } = await import("../src/econ-releases.mjs");
  resetEconSchemaCacheForTests();
  const e = env({});
  const T1 = "2026-12-01T15:00:00.000Z", T2 = "2026-12-01T13:30:00.000Z";
  await upsertReleases(e.DB, [{ title: "Inflation Rate MoM", time: T2, currency: "USD", actual: 0.3, forecast: 0.3 }]);
  const events = [
    { title: "JOLTS Job Openings", currency: "USD", impact: "High", time: T1 },
    { title: "ISM Manufacturing PMI", currency: "USD", impact: "High", time: T1 },
    { title: "CPI m/m", currency: "USD", impact: "High", time: T2 },
    { title: "Building Permits", currency: "USD", impact: "Medium", time: T1 },
    { title: "German ifo", currency: "EUR", impact: "High", time: T1 }
  ];
  const now = Date.parse("2026-12-01T18:30:00Z");
  const out = await calendarValueIssues(e, events, now);
  assert.deepEqual(out.map((x) => x.detail.title), ["JOLTS Job Openings"], "CPI has its value; ISM is a known gap (TV-exit #9); medium and non-USD are not watched");
  assert.equal(out[0].one_shot, true);
  assert.match(out[0].key, /^calendar_value_missing:2026-12-01T15:00:jolts-job-openings$/);
  assert.deepEqual(await calendarValueIssues(e, events, Date.parse("2026-12-01T17:30:00Z")), [], "within 3 hours: not yet");
  assert.deepEqual(await calendarValueIssues(e, events, Date.parse("2026-12-02T16:00:00Z")), [], "older than a day: no longer watched");
});

test("TX-fix1: calendar_value_missing reads the event's own series: Core PCE's value at 13:30 does not cover Personal Income", async () => {
  const { calendarValueIssues, ownReleasePresent } = await import("../src/health-alerts.mjs");
  const { upsertReleases, resetEconSchemaCacheForTests } = await import("../src/econ-releases.mjs");
  resetEconSchemaCacheForTests();
  const e = env({});
  const T = "2026-12-04T13:30:00.000Z";
  await upsertReleases(e.DB, [{ title: "Core PCE Price Index MoM", time: T, currency: "USD", actual: 0.2, forecast: 0.2 }]);
  const events = [
    { title: "Core PCE Price Index m/m", currency: "USD", impact: "High", time: T },
    { title: "Personal Income m/m", currency: "USD", impact: "High", time: T }
  ];
  const now = Date.parse("2026-12-04T17:00:00Z");
  assert.deepEqual((await calendarValueIssues(e, events, now)).map((x) => x.detail.title), ["Personal Income m/m"], "the value at the minute is Core PCE's, not Personal Income's");
  await upsertReleases(e.DB, [{ title: "Personal Income MoM", time: T, currency: "USD", actual: 0.3, forecast: 0.3 }]);
  assert.deepEqual(await calendarValueIssues(e, events, now), [], "with its own value stored: no alert");
  // The official series' stored title also counts (ForexFactory "Non-Farm Employment Change" is "Non Farm Payrolls").
  assert.equal(ownReleasePresent({ title: "Non-Farm Employment Change" }, [{ title: "Non Farm Payrolls", actual: 150000 }]), true);
  assert.equal(ownReleasePresent({ title: "Prelim GDP q/q" }, [{ title: "GDP Growth Rate QoQ 2nd Est", actual: 2.1 }]), true);
  assert.equal(ownReleasePresent({ title: "Core CPI m/m" }, [{ title: "Inflation Rate MoM", actual: 0.3 }]), false, "core and headline stay apart");
  assert.equal(ownReleasePresent({ title: "Personal Income m/m" }, [{ title: "Personal Income MoM", actual: null }]), false, "a row without a value is not a value");
});

test("TX-fix1: each served alert carries its severity: fault for a stopped room, a fail-closed Omega, an unverified symbol or stopped market data, late otherwise", async () => {
  const { alertSeverity, FAULT_ALERT_KINDS } = await import("../src/health-alerts.mjs");
  assert.deepEqual([...FAULT_ALERT_KINDS].sort(), ["calendar_stale", "feed_bridge_disconnected", "limit_fail_closed", "macro_feed_stale", "market_data_stale", "omega_symbol", "sl_missing", "war_room_stale"]);
  assert.equal(alertSeverity("market_data_stale"), "fault");
  assert.equal(alertSeverity("limit_fail_closed"), "fault");
  for (const k of ["usdt_series_stale", "calendar_value_missing", "calendar_value_mismatch", "market_data_fallback", "dxy_anchor_stale", "anything_new", null]) assert.equal(alertSeverity(k), "late", String(k));
});

test("TV-exit #9: calendar_value_mismatch for an official first print that disagreed with the stored value, once per release", async () => {
  const { calendarMismatchIssues } = await import("../src/health-alerts.mjs");
  const { ECON_SCHEMA_SQL } = await import("../src/econ-releases.mjs");
  const e = env({});
  for (const sql of ECON_SCHEMA_SQL) await e.DB.prepare(sql).run();
  await e.DB.prepare("INSERT INTO econ_official_checks (release_time, series_key, title, stored, official, period, agrees, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind("2026-12-04T13:30:00.000Z", "nfp", "Non Farm Payrolls", 64000, 119000, "2026-11", 0, "2026-12-04T13:50:00.000Z").run();
  await e.DB.prepare("INSERT INTO econ_official_checks (release_time, series_key, title, stored, official, period, agrees, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind("2026-12-04T13:30:00.000Z", "unemployment", "Unemployment Rate", 4.2, 4.2, "2026-11", 1, "2026-12-04T13:50:00.000Z").run();
  const out = await calendarMismatchIssues(e, Date.parse("2026-12-04T15:00:00Z"));
  assert.deepEqual(out.map((x) => x.key), ["calendar_value_mismatch:2026-12-04T13:30:nfp"]);
  assert.equal(out[0].one_shot, true);
  assert.doesNotMatch(out[0].subject, /64000|119000/, "no value in the subject");
  assert.deepEqual(await calendarMismatchIssues(e, Date.parse("2026-12-06T15:00:00Z")), [], "older than a day");
});

test("FB1: feed_bridge_disconnected and macro_feed_stale (faults) while gold trades; quiet when the feed serves, when fresh, and on a closed market", async () => {
  const { feedBridgeIssues, FEED_BRIDGE_STALE_MS, alertSeverity } = await import("../src/health-alerts.mjs");
  const now = Date.parse("2026-12-01T14:50:00Z");
  const M = 60_000;
  const make = ({ feed = false, primary = "mt5", feedLast = now - 14 * H, macroLast = now - 14 * H, connected = 0 } = {}) => {
    const e = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1m": JSON.stringify({ fallback: { since_sec: (now - 40 * H) / 1000, primary, feed } }) }) });
    const db = e.DB.raw;
    db.exec("CREATE TABLE corpus_sources (source TEXT, last_minute_ms INTEGER, updated_ms INTEGER)");
    db.exec("CREATE TABLE corpus_feeds (source TEXT, bridge_id TEXT, updated_ms INTEGER)");
    db.exec("CREATE TABLE omega_feed_bridges (bridge_id TEXT, role TEXT, state TEXT, synced_ms INTEGER)");
    const ins = db.prepare("INSERT INTO corpus_sources VALUES (?, ?, ?)");
    ins.run("mt5:feed-server:XAUUSD", feedLast, now - M);
    ins.run("mt5:exec-server:XAUUSD.m", now - 2 * M, now - M);
    for (const b of ["EURUSD", "USOIL", "XAGUSD"]) ins.run(`mt5macro:feed-server:${b}`, b === "EURUSD" ? now - 2 * M : macroLast, now - M);
    ins.run("mt5macro:old-server:USDJPY", now - 30 * 24 * H, now - 30 * 24 * H); // not seen for 30 days: still the source the reader reads (FB2 a)
    db.prepare("INSERT INTO corpus_feeds VALUES (?, ?, ?)").run("mt5:feed-server:XAUUSD", "oanda", now - M);
    db.prepare("INSERT INTO omega_feed_bridges VALUES (?, ?, ?, ?)").run("oanda", "feed", JSON.stringify({ connected }), now - M);
    return e;
  };
  const down = await feedBridgeIssues(make(), now);
  assert.deepEqual(down.map((a) => a.kind), ["feed_bridge_disconnected", "macro_feed_stale"]);
  const [fb, macro] = down;
  assert.match(fb.subject, /^Feed bridge disconnected: its last gold bar closed 2026-12-01 00:51 UTC and its terminal reports no broker connection\. The executor's broker serves/);
  assert.deepEqual([fb.detail.terminal_connected, fb.detail.serving], [false, "mt5_executor"]);
  assert.match(macro.subject, /^Macro feed stale: 3 of 4 MT5 macro symbols \(USDJPY, USOIL, XAGUSD\) have no bar for over 30 minutes of gold's trading time/);
  assert.deepEqual(macro.detail.stale.map((x) => x.base), ["USDJPY", "USOIL", "XAGUSD"]);
  for (const a of down) {
    assert.equal(alertSeverity(a.kind), "fault");
    // FB3: the detail's hint names "the server name" and "a login" in words; no value (the fixture's server names, a
    // login number, an account or a price) ever appears, and the subject (Telegram) mentions neither at all.
    assert.doesNotMatch(a.subject + JSON.stringify(a.detail), /feed-server|exec-server|old-server|acct_|\d{6,}|\d{4}\.\d/i, "no server name, login number, account or price");
    assert.doesNotMatch(a.subject, /server|login/i, "the subject names no server and no login");
  }
  // The quiet cases drop USDJPY's month-old source (alone it is past MACRO_SINGLE_STALE_MS and would open the alert).
  // The feed serves (mark feed true): no disconnected alert, even with an old feed source row.
  const quiet = (o) => { const e = make(o); e.DB.raw.prepare("DELETE FROM corpus_sources WHERE source = ?").run("mt5macro:old-server:USDJPY"); return e; };
  assert.deepEqual((await feedBridgeIssues(quiet({ feed: true, macroLast: now - 2 * M }), now)).map((a) => a.kind), []);
  // Just under the threshold: quiet.
  assert.deepEqual((await feedBridgeIssues(quiet({ feedLast: now - FEED_BRIDGE_STALE_MS + 2 * M, macroLast: now - FEED_BRIDGE_STALE_MS + 2 * M }), now)).map((a) => a.kind), []);
  // Not under MT5 primary: the disconnected alert does not apply (the macro check still does).
  assert.deepEqual((await feedBridgeIssues(make({ primary: null }), now)).map((a) => a.kind), ["macro_feed_stale"]);
  // A closed market (Saturday) and the first 30 minutes after the reopen: quiet.
  assert.deepEqual(await feedBridgeIssues(make(), Date.parse("2026-12-05T12:00:00Z")), []);
  assert.deepEqual(await feedBridgeIssues(make(), Date.parse("2026-12-06T23:10:00Z")), []);
  // #741 review: a base with a stale old-server row and a fresh current one is judged on the source the reader uses.
  const twoSources = quiet({ feed: true, macroLast: now - 2 * M });
  twoSources.DB.raw.prepare("INSERT INTO corpus_sources VALUES (?, ?, ?)").run("mt5macro:older-server:XAGUSD", now - 10 * H, now - 2 * H);
  assert.deepEqual((await feedBridgeIssues(twoSources, now)).map((a) => a.kind), [], "the fresh XAGUSD source is the one read");
  // A refreshed source row with no bars (last_minute_ms NULL) is never the one read; the fresh source stands.
  twoSources.DB.raw.prepare("INSERT INTO corpus_sources VALUES (?, ?, ?)").run("mt5macro:empty-server:USOIL", null, now);
  assert.deepEqual((await feedBridgeIssues(twoSources, now)).map((a) => a.kind), [], "an empty newer row does not hide the fresh USOIL source");
  // A base whose only rows have no bars is reported missing.
  const onlyEmpty = quiet({ feed: true, macroLast: now - 2 * M });
  onlyEmpty.DB.raw.prepare("INSERT INTO corpus_sources VALUES (?, ?, ?)").run("mt5macro:feed-server:USDCHF", null, now - M);
  const missing = (await feedBridgeIssues(onlyEmpty, now)).find((a) => a.kind === "macro_feed_stale");
  assert.deepEqual(missing.detail.stale, [{ base: "USDCHF", last_close: null }]);
  // detectHealthIssues carries them.
  const kinds = (await detectHealthIssues(make(), now)).map((a) => a.kind);
  assert.ok(kinds.includes("feed_bridge_disconnected") && kinds.includes("macro_feed_stale"));
});

test("FB2: macro_feed_stale counts a bridge down for over 7 days, needs two bases or one past 3 trading hours, and logs a failed query", async () => {
  const { feedBridgeIssues, MACRO_SINGLE_STALE_MS } = await import("../src/health-alerts.mjs");
  const M = 60_000;
  assert.equal(MACRO_SINGLE_STALE_MS, 3 * H);
  const make = (now, last) => {
    const e = env({ SIGNAL_CACHE: kv({}) });
    const db = e.DB.raw;
    db.exec("CREATE TABLE corpus_sources (source TEXT, last_minute_ms INTEGER, updated_ms INTEGER)");
    db.exec("CREATE TABLE corpus_feeds (source TEXT, bridge_id TEXT, updated_ms INTEGER)");
    for (const [b, t, u] of last) db.prepare("INSERT INTO corpus_sources VALUES (?, ?, ?)").run(`mt5macro:feed-server:${b}`, t, u ?? t);
    return e;
  };
  const kindsAt = async (now, last) => (await feedBridgeIssues(make(now, last), now)).map((a) => a.kind);
  // (a) The bridge down for 8 days (no source updated in the window): still alerts, the reader still reads these sources.
  const wed = Date.parse("2026-12-09T14:00:00Z");
  const old = wed - 8 * 24 * H;
  const longDown = await feedBridgeIssues(make(wed, [["EURUSD", old], ["XAGUSD", old]]), wed);
  assert.deepEqual(longDown.map((a) => a.detail.stale.map((x) => x.base)), [["EURUSD", "XAGUSD"]]);
  // A base whose sources have no bar and none seen in 7 days is not counted.
  assert.deepEqual(await kindsAt(wed, [["EURUSD", wed - 2 * M], ["USDCHF", null, old]]), []);
  // (b) One base alone (oil's own session) 1 hour behind: quiet; past 3 trading hours: alerts, with its threshold.
  const tue = Date.parse("2026-12-01T14:50:00Z");
  assert.deepEqual(await kindsAt(tue, [["EURUSD", tue - 2 * M], ["XAGUSD", tue - 2 * M], ["USOIL", tue - H]]), []);
  const one = await feedBridgeIssues(make(tue, [["EURUSD", tue - 2 * M], ["XAGUSD", tue - 2 * M], ["USOIL", tue - 4 * H]]), tue);
  assert.match(one[0].subject, /^Macro feed stale: 1 of 3 MT5 macro symbols \(USOIL\) have no bar for over 180 minutes of gold's trading time/);
  // Two bases 40 minutes behind: alerts at the 30-minute threshold.
  assert.deepEqual(await kindsAt(tue, [["EURUSD", tue - 40 * M], ["XAGUSD", tue - 40 * M], ["USOIL", tue - 2 * M]]), ["macro_feed_stale"]);
  // Trading time: oil's last bar Friday 21:00 UTC, now Sunday 23:45 UTC (gold reopened 23:00): 1 h 45 of trading time, quiet.
  const sun = Date.parse("2026-12-06T23:45:00Z");
  assert.deepEqual(await kindsAt(sun, [["EURUSD", sun - 2 * M], ["XAGUSD", sun - 2 * M], ["USOIL", Date.parse("2026-12-04T20:59:00Z")]]), []);
  // (c) A failed query (no corpus table) is logged, never thrown.
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  try { assert.deepEqual(await feedBridgeIssues(env({ SIGNAL_CACHE: kv({}) }), tue), []); } finally { console.error = orig; }
  assert.ok(errors.some((x) => x.startsWith("feed_bridge_macro_query_failed")), errors.join("|"));
});

test("FB2 (f): calendar_stale (fault) when the copy is last week's from Sunday 22:00Z; calendar_refresh_failing (late) after 24 trading hours; quiet otherwise", async () => {
  const { calendarIssues, alertSeverity } = await import("../src/health-alerts.mjs");
  const { CALENDAR_KEY, CALENDAR_BACKOFF_KEY } = await import("../src/econ-calendar.mjs");
  const copy = (fetchedAt, times) => JSON.stringify({ fetched_at: fetchedAt, events: times.map((time) => ({ title: "x", currency: "USD", impact: "High", time })) });
  const thisWeek = ["2026-11-30T13:30:00.000Z", "2026-12-04T13:30:00.000Z"];
  const lastWeek = ["2026-11-24T13:30:00.000Z", "2026-11-27T13:30:00.000Z"];
  const marker = JSON.stringify({ until: "2026-12-01T16:00:00.000Z", failures: 7, since: "2026-12-01T05:30:00.000Z", last_error: "http_429" });
  const at = (cache, now) => calendarIssues(env({ SIGNAL_CACHE: kv(cache) }), now);
  const tue = Date.parse("2026-12-01T15:45:00Z");
  // A copy 10 hours old of this week: quiet (normal under the export's refusals).
  assert.deepEqual(await at({ [CALENDAR_KEY]: copy("2026-12-01T05:12:20.179Z", thisWeek), [CALENDAR_BACKOFF_KEY]: marker }, tue), []);
  // 20 hours (19 of trading time): quiet. Over 24 hours of gold's trading time, the week covered:
  // calendar_refresh_failing (late); the subject names ForexFactory and the last success only, the failures stay in the detail.
  assert.deepEqual(await at({ [CALENDAR_KEY]: copy("2026-11-30T19:45:00.000Z", thisWeek), [CALENDAR_BACKOFF_KEY]: marker }, tue), []);
  const [failing] = await at({ [CALENDAR_KEY]: copy("2026-11-30T12:00:00.000Z", thisWeek), [CALENDAR_BACKOFF_KEY]: marker }, tue);
  assert.equal(failing.kind, "calendar_refresh_failing");
  assert.equal(alertSeverity(failing.kind), "late");
  assert.equal(failing.subject, "Economic calendar refresh failing: the ForexFactory weekly export was last fetched 2026-11-30 12:00 UTC. This week's events are in; a changed rating, time or forecast since then is not.");
  assert.deepEqual(failing.detail, { last_success: "2026-11-30T12:00:00.000Z", failures: 7, last_error: "http_429", next_try: "2026-12-01T16:00:00.000Z", covers_week: true });
  // The Sunday rollover failed: calendar_stale (fault) from 22:00Z, before gold reopens.
  const roll = (now) => at({ [CALENDAR_KEY]: copy("2026-12-05T20:00:00.000Z", lastWeek), [CALENDAR_BACKOFF_KEY]: marker }, now);
  assert.deepEqual(await roll(Date.parse("2026-12-06T21:59:00Z")), [], "Sunday before 22:00Z: quiet");
  const [stale] = await roll(Date.parse("2026-12-06T22:00:00Z"));
  assert.equal(stale.kind, "calendar_stale");
  assert.equal(alertSeverity(stale.kind), "fault");
  assert.equal(stale.subject, "Economic calendar stale: the ForexFactory weekly export holds no event of this week (last fetched 2026-12-05 20:00 UTC). The event-risk gate, the Calendar Agent, the macro room and the official release checks read last week's events.");
  assert.equal((await roll(Date.parse("2026-12-07T09:00:00Z")))[0].kind, "calendar_stale", "Monday too");
  for (const a of [failing, stale]) assert.doesNotMatch(a.subject + JSON.stringify(a.detail), /https?:|faireconomy/i, "no URL");
  assert.doesNotMatch(failing.subject + stale.subject, /429|fetches failed/, "no error code in the subjects");
  // Saturday: quiet. No copy and no failure on record: quiet. No copy while fetches fail: calendar_stale "missing".
  assert.deepEqual(await at({ [CALENDAR_KEY]: copy("2026-11-27T12:00:00.000Z", lastWeek) }, Date.parse("2026-12-05T12:00:00Z")), []);
  assert.deepEqual(await at({}, tue), []);
  const [missing] = await at({ [CALENDAR_BACKOFF_KEY]: marker }, tue);
  assert.equal(missing.kind, "calendar_stale");
  assert.match(missing.subject, /^Economic calendar missing: no copy of the ForexFactory weekly export is stored\./);
});

test("FB3: feed_bridge_disconnected carries the feed's last ingest refusal (code only) and a hint, never a server name", async () => {
  const { feedBridgeIssues, feedDisconnectHint } = await import("../src/health-alerts.mjs");
  const now = Date.parse("2026-12-01T14:50:00Z");
  const M = 60_000;
  const make = ({ state = { connected: false, terminal_error: null }, refusals = [] } = {}) => {
    const e = env({ SIGNAL_CACHE: kv({ "market-data:v2:series:OANDA:XAUUSD|1m": JSON.stringify({ fallback: { primary: "mt5", feed: false } }) }) });
    const db = e.DB.raw;
    db.exec("CREATE TABLE corpus_sources (source TEXT, last_minute_ms INTEGER, updated_ms INTEGER)");
    db.exec("CREATE TABLE corpus_feeds (source TEXT, bridge_id TEXT, updated_ms INTEGER)");
    db.exec("CREATE TABLE omega_feed_bridges (bridge_id TEXT, role TEXT, state TEXT, synced_ms INTEGER)");
    db.exec("CREATE TABLE omega_feed_refusals (bridge_id TEXT, lane TEXT, code TEXT, first_ms INTEGER, last_ms INTEGER, count INTEGER)");
    db.prepare("INSERT INTO corpus_sources VALUES (?, ?, ?)").run("mt5:feed-server:XAUUSD", now - 14 * H, now - M);
    db.prepare("INSERT INTO corpus_feeds VALUES (?, ?, ?)").run("mt5:feed-server:XAUUSD", "oanda", now - M);
    db.prepare("INSERT INTO omega_feed_bridges VALUES (?, ?, ?, ?)").run("oanda", "feed", JSON.stringify(state), now - M);
    for (const r of refusals) db.prepare("INSERT INTO omega_feed_refusals VALUES (?, ?, ?, ?, ?, ?)").run("oanda", r.lane, r.code, r.first, r.last, r.count);
    return e;
  };
  const first = (e) => feedBridgeIssues(e, now).then((x) => x.find((a) => a.kind === "feed_bridge_disconnected"));
  // A gold broker_mismatch run after the last bar: named with its lane, run and count, and the hint says what to check.
  const mism = await first(make({ state: { connected: true, terminal_error: null }, refusals: [
    { lane: "gold", code: "broker_mismatch", first: now - 13 * H, last: now - M, count: 780 },
    { lane: "macro", code: "broker_mismatch", first: now - 13 * H, last: now - M, count: 780 }
  ] }));
  assert.deepEqual(mism.detail.last_refusal, { lane: "gold", code: "broker_mismatch", since: "2026-12-01T01:50:00.000Z", last: "2026-12-01T14:49:00.000Z", count: 780 });
  assert.match(mism.detail.hint, /server its terminal reports differs from the stored login's server\. Check the server name exactly as MT5 shows it/);
  assert.doesNotMatch(mism.detail.hint, /never attempted/, "the terminal is connected");
  // A terminal with no connection and no error never tried a login: said even without a refusal.
  const never = await first(make());
  assert.equal(never.detail.last_refusal, null);
  assert.match(never.detail.hint, /never attempted a login\. Check the server name\./);
  // A terminal error means it tried: no such hint. A refusal older than the last bar is not this outage's.
  const tried = await first(make({ state: { connected: false, terminal_error: "authorization failed" }, refusals: [{ lane: "gold", code: "pair_mismatch", first: now - 20 * H, last: now - 15 * H, count: 3 }] }));
  assert.equal(tried.detail.last_refusal, null, "refused before the last stored bar");
  assert.equal("hint" in tried.detail, false);
  // Another code is named as is.
  assert.equal(feedDisconnectHint({ refusal: { code: "shifted_copy" }, connected: true }), "The feed's bars are refused (shifted_copy).");
  assert.equal(feedDisconnectHint({ connected: null }), null);
  // No refusals table yet (a Worker before FB3's first sync): the alert still opens.
  const bare = make();
  bare.DB.raw.exec("DROP TABLE omega_feed_refusals");
  assert.equal((await first(bare)).detail.last_refusal, null);
  for (const a of [mism, never, tried]) assert.doesNotMatch(a.subject + JSON.stringify(a.detail), /feed-server|authorization failed/, "no server name and no terminal error text");
});

test("MF-4: calendar_stale says when the gate reads the broker's MQL5 calendar meanwhile, and gate_source none when MQL5 is stale", async () => {
  const { calendarIssues } = await import("../src/health-alerts.mjs");
  const { CALENDAR_KEY } = await import("../src/econ-calendar.mjs");
  const now = Date.parse("2026-12-07T09:00:00Z");
  const cache = { [CALENDAR_KEY]: JSON.stringify({ fetched_at: "2026-12-05T20:00:00.000Z", events: [{ title: "x", currency: "USD", impact: "High", time: "2026-11-27T13:30:00.000Z" }] }) };
  const withMt5 = (lastOkMs) => {
    const e = env({ SIGNAL_CACHE: kv(cache) });
    e.DB.raw.exec("CREATE TABLE IF NOT EXISTS mt5_calendar (value_id TEXT PRIMARY KEY, title TEXT NOT NULL, time TEXT NOT NULL, currency TEXT NOT NULL, importance INTEGER, actual REAL, forecast REAL, previous REAL, unit TEXT, received_ms INTEGER NOT NULL)");
    e.DB.raw.prepare("INSERT INTO mt5_calendar VALUES ('1', 'CPI m/m', '2026-12-08T13:30:00.000Z', 'USD', 3, NULL, 0.3, 0.2, '1', ?)").run(lastOkMs);
    e.DB.raw.exec("CREATE TABLE IF NOT EXISTS mt5_calendar_status (id INTEGER PRIMARY KEY, last_payload_ms INTEGER, last_ok_ms INTEGER, last_error TEXT, last_events INTEGER, written_ms INTEGER)");
    e.DB.raw.prepare("INSERT INTO mt5_calendar_status VALUES (1, ?, ?, NULL, 40, ?)").run(lastOkMs, lastOkMs, lastOkMs);
    return e;
  };
  const [none] = await calendarIssues(env({ SIGNAL_CACHE: kv(cache) }), now);
  assert.equal(none.detail.gate_source, "none");
  assert.match(none.subject, /The event-risk gate, the Calendar Agent, the macro room and the official release checks read last week's events\.$/);
  const [stale] = await calendarIssues(withMt5(now - 36 * 3_600_000), now);
  assert.equal(stale.detail.gate_source, "none", "36 hours old: not a silent MQL5 cover");
  const [fb] = await calendarIssues(withMt5(now - 5 * 60_000), now);
  assert.equal(fb.kind, "calendar_stale");
  assert.equal(fb.detail.gate_source, "mt5");
  assert.match(fb.subject, /The event-risk gate and the council read the broker's MQL5 calendar meanwhile \(importance 3 as High\), which covers only through 2026-12-09 08:55 UTC; beyond that no source covers this week\./);
  assert.equal(fb.detail.mt5_covered_until, "2026-12-09T08:55:00.000Z", "two days after its last payload, never the whole week");
});

test("MF-5: mt5_calendar_stale (late) when the MQL5 calendar is not taken for over an hour of trading time: refused (code) or not arriving", async () => {
  const { mt5CalendarIssue, alertSeverity, MT5_CALENDAR_STALE_MS } = await import("../src/health-alerts.mjs");
  assert.equal(MT5_CALENDAR_STALE_MS, 30 * 60_000);
  const now = Date.parse("2026-12-02T03:00:00Z"); // Wednesday, gold trades
  const H = 3_600_000;
  const at = (row) => {
    const e = env({ SIGNAL_CACHE: kv({}) });
    if (row) {
      e.DB.raw.exec("CREATE TABLE IF NOT EXISTS mt5_calendar_status (id INTEGER PRIMARY KEY, last_payload_ms INTEGER, last_ok_ms INTEGER, last_error TEXT, last_events INTEGER, written_ms INTEGER)");
      e.DB.raw.prepare("INSERT INTO mt5_calendar_status VALUES (1, ?, ?, ?, ?, NULL)").run(row.payload ?? null, row.ok ?? null, row.error ?? null, row.events ?? null);
    }
    return mt5CalendarIssue(e, now);
  };
  assert.equal(await at(null), null, "never arrived here: quiet");
  assert.equal(await at({ ok: now - 25 * 60_000, payload: now - 25 * 60_000, events: 40 }), null, "25 minutes: quiet");
  assert.equal((await at({ ok: now - 35 * 60_000, payload: now - 35 * 60_000, events: 40 })).kind, "mt5_calendar_stale", "35 minutes of trading time");
  const gone = await at({ ok: now - 36 * H, payload: now - 36 * H, events: 40 });
  assert.equal(gone.kind, "mt5_calendar_stale");
  assert.equal(alertSeverity(gone.kind), "late");
  assert.match(gone.subject, /last taken 2026-11-30 15:00 UTC; nothing has arrived from the bridge since/);
  const refused = await at({ ok: now - 3 * H, payload: now - 60_000, error: "broker_mismatch" });
  assert.match(refused.subject, /the bridge still sends it and it is refused \(broker_mismatch\)/);
  assert.equal(refused.detail.refusal, "broker_mismatch");
  const never = await at({ ok: null, payload: now - 2 * H, error: "no_active_user" });
  assert.match(never.subject, /last taken never; the bridge still sends it and it is refused \(no_active_user\)/);
  // Only the status row counts: mt5_calendar's received_ms moves only on a changed value (an old row is not a stop).
  const e = env({ SIGNAL_CACHE: kv({}) });
  e.DB.raw.exec("CREATE TABLE IF NOT EXISTS mt5_calendar (value_id TEXT PRIMARY KEY, title TEXT NOT NULL, time TEXT NOT NULL, currency TEXT NOT NULL, importance INTEGER, actual REAL, forecast REAL, previous REAL, unit TEXT, received_ms INTEGER NOT NULL)");
  e.DB.raw.prepare("INSERT INTO mt5_calendar VALUES ('1', 'CPI m/m', '2026-12-03T15:00:00.000Z', 'USD', 3, NULL, NULL, NULL, '1', ?)").run(Date.parse("2026-12-01T15:03:00Z"));
  assert.equal(await mt5CalendarIssue(e, now), null, "rows without a status row: quiet");
  // A Saturday: quiet.
  e.DB.raw.exec("CREATE TABLE IF NOT EXISTS mt5_calendar_status (id INTEGER PRIMARY KEY, last_payload_ms INTEGER, last_ok_ms INTEGER, last_error TEXT, last_events INTEGER, written_ms INTEGER)");
  e.DB.raw.prepare("INSERT INTO mt5_calendar_status VALUES (1, ?, ?, NULL, 40, NULL)").run(Date.parse("2026-12-04T20:00:00Z"), Date.parse("2026-12-04T20:00:00Z"));
  assert.equal(await mt5CalendarIssue(e, Date.parse("2026-12-05T12:00:00Z")), null);
  for (const a of [gone, refused, never]) assert.doesNotMatch(a.subject + JSON.stringify(a.detail), /server|login|account/i);
});

test("SL-D2 (#756): sl_missing is a fault per ticket; it clears only on the same ticket's event or a snapshot with its stop", async () => {
  const { alertSeverity, slMissingIssues, SL_MISSING_LOOKBACK_MS } = await import("../src/health-alerts.mjs");
  const tNow = Date.parse("2026-12-01T15:00:00Z"), M = 60_000;
  const setup = ({ events = [], snapshot = null } = {}) => {
    const e = env({ SIGNAL_CACHE: kv({}) });
    e.DB.raw.exec("CREATE TABLE IF NOT EXISTS omega_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ms INTEGER, actor TEXT, action TEXT, detail TEXT)");
    e.DB.raw.exec("CREATE TABLE IF NOT EXISTS omega_bridge (id INTEGER PRIMARY KEY, state TEXT)");
    for (const [ms, action, detail] of events) e.DB.raw.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, 'bridge', ?, ?)").run(ms, action, JSON.stringify(detail));
    if (snapshot) e.DB.raw.prepare("INSERT INTO omega_bridge (id, state) VALUES (1, ?)").run(JSON.stringify(snapshot));
    return e;
  };
  const miss = (ms, ticket, side = "BUY") => [ms, "sl_missing", { ticket, side, prev_sl: 2650.5, cur_sl: 0, external: true }];
  const keys = async (e) => (await slMissingIssues(e, tNow)).map((a) => a.key);

  // Two tickets, the older one is not hidden behind the newer one; one alert each, fault, no price.
  const two = setup({ events: [miss(tNow - 30 * M, 9123), miss(tNow - 20 * M, 9124, "SELL"), miss(tNow - 10 * M, 9123)] });
  const both = await slMissingIssues(two, tNow);
  assert.deepEqual(both.map((a) => a.key), ["sl_missing:9123", "sl_missing:9124"]);
  assert.equal(alertSeverity("sl_missing"), "fault");
  assert.deepEqual([both[0].detail.count, both[0].detail.side, both[1].detail.side], [2, "BUY", "SELL"]);
  assert.match(both[0].subject, /#9123 \(BUY\) has no stop loss.*10 minutes ago.*does not close it/);
  for (const a of both) assert.doesNotMatch(a.subject + JSON.stringify(a.detail), /2650/, "no price");
  assert.ok((await detectHealthIssues(two, tNow)).some((a) => a.key === "sl_missing:9124"), "wired into the sweep");

  // Another ticket's close, an event before the sl_missing, or a target-only owner modify clear nothing.
  assert.deepEqual(await keys(setup({ events: [
    [tNow - 40 * M, "position_closed", { ticket: 9123 }], miss(tNow - 30 * M, 9123),
    [tNow - 20 * M, "position_closed", { ticket: 777 }],
    [tNow - 15 * M, "owner_modify_position", { ticket: 9123, from: { sl: null, tp: 1 }, to: { sl: null, tp: 2 } }]
  ] })), ["sl_missing:9123"]);
  // The same ticket's later close, reconcile or owner modify setting a stop clears it.
  for (const ev of [[tNow - 5 * M, "position_closed", { ticket: 9123 }], [tNow - 5 * M, "intent_reconciled", { id: "manual:mp:9123:x", ticket: 9123 }], [tNow - 5 * M, "owner_modify_position", { ticket: 9123, to: { sl: 2651, tp: null } }]]) {
    assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123), ev] })), [], ev[1]);
  }
  // A later snapshot with that ticket's stop above 0 clears it; an older one does not.
  const pos = (sl) => ({ ticket: 9123, side: "BUY", sl });
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123)], snapshot: { received_ms: tNow - M, positions: [pos(2651)] } })), []);
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123)], snapshot: { received_ms: tNow - 40 * M, positions: [pos(2651)] } })), ["sl_missing:9123"]);
  // A connected snapshot newer than the event that no longer lists the ticket: the position is gone (no position_closed row).
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123), miss(tNow - 20 * M, 9124)], snapshot: { connected: true, received_ms: tNow - M, positions: [{ ticket: 9124, side: "BUY", sl: 0 }] } })), ["sl_missing:9124"]);
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123)], snapshot: { connected: true, received_ms: tNow - M, positions: [] } })), [], "a connected terminal with no position left");
  // Never from a disconnected snapshot, one without a position list, or one older than the event.
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123)], snapshot: { connected: false, received_ms: tNow - M, positions: [] } })), ["sl_missing:9123"], "disconnected");
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123)], snapshot: { connected: true, received_ms: tNow - M } })), ["sl_missing:9123"], "no position list");
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123)], snapshot: { connected: true, received_ms: tNow - 40 * M, positions: [] } })), ["sl_missing:9123"], "older than the event");
  // The clearing read is scoped to the alerted tickets: 1500 other tickets' events after the close do not hide it.
  const busy = setup({ events: [miss(tNow - 30 * M, 9123), [tNow - 29 * M, "position_closed", { ticket: 9123 }]] });
  const ins = busy.DB.raw.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, 'bridge', 'intent_reconciled', ?)");
  for (let i = 0; i < 1500; i += 1) ins.run(tNow - 28 * M + i, JSON.stringify({ id: `x${i}`, ticket: 100000 + i }));
  assert.deepEqual(await keys(busy), []);
  // An owner modify the terminal has not applied: a fresh snapshot after it still shows no stop, so it stays open.
  const pending = await slMissingIssues(setup({ events: [miss(tNow - 30 * M, 9123), [tNow - 5 * M, "owner_modify_position", { ticket: 9123, to: { sl: 2651 } }]], snapshot: { received_ms: tNow - M, positions: [pos(0)] } }), tNow);
  assert.deepEqual([pending.length, pending[0].detail.cleared_by, pending[0].detail.snapshot_open_without_stop], [1, "owner_modify_position", true]);
  // ...but not a stale one (over 5 minutes), nor one from before the modify.
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123), [tNow - 10 * M, "owner_modify_position", { ticket: 9123, to: { sl: 2651 } }]], snapshot: { received_ms: tNow - 6 * M, positions: [pos(0)] } })), []);
  assert.deepEqual(await keys(setup({ events: [miss(tNow - 30 * M, 9123), [tNow - 2 * M, "owner_modify_position", { ticket: 9123, to: { sl: 2651 } }]], snapshot: { received_ms: tNow - 3 * M, positions: [pos(0)] } })), []);
  // Older than the 7-day window: no alert. No table: no alert, no throw.
  assert.deepEqual(await keys(setup({ events: [miss(tNow - SL_MISSING_LOOKBACK_MS - M, 9123)] })), []);
  assert.deepEqual(await slMissingIssues(env({ SIGNAL_CACHE: kv({}) }), tNow), []);
});
