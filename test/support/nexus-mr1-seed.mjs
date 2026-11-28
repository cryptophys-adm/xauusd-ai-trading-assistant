// MR1: the Model router card's fixtures (test/fixtures/nexus-mr1/*.json) are this seed's answers from CL1 PR2's real
// GET /api/model-router read (src/provider-router.mjs readModelRouter, wrapped in { status: "ok", … } as src/index.ts
// does) over a seeded sqlite D1 (migration 0029_router_calls.sql, omega_events, engine_decisions, ai_usage_daily) and KV
// (the Claude breaker, the rollback state):
//   healthy.json             both switches on since 00:05 UTC; Beam answers most calls, Claude Haiku some, the rest Workers AI;
//   breaker-rollback.json    the Claude breaker open (rate limited); Claude rolled back for decision_council on validity
//                            (27 of 29 answers valid, 93.1%), Beam for war_room_conclusion on timeouts (2 of 76, 2.6%),
//                            and an older Beam rollback on tf_room_conclusion cleared by the owner's re-arm;
//   haiku-near-cap.json      Claude's spend today USD 0.85 of 1.00;   haiku-at-cap.json   USD 1.00 of 1.00;
//   beam-exhausted.json      Beam's input tokens reach 6M at 05:20 UTC (later calls skipped with limit_tokens_in);
//   router-off.json          both switches off since 07:40 UTC (today's routed calls before it stay in the window);
//   empty.json               both switches on, no routed call yet;
//   payload-error.json       the read without its D1: the top-level fields and error "unavailable";
//   http-404-today.json      what the proxy gives before PR2 deploys: the AI Worker's unrouted /api/* body (a 404);
//   http-502.json            the Nexus proxy's own 502 body when the AI Worker binding throws.
// test/nexus-mr1-router-card.test.mjs checks each file against this seed, byte for byte, once src/provider-router.mjs is on
// this branch. Until CL1 PR2 (#687) merges, run it over a checkout of the PR:
//   git archive origin/pr-687 src migrations | tar -x -C <dir>; ln -s "$PWD/node_modules" <dir>/node_modules
//   node test/support/nexus-mr1-seed.mjs --write --router <dir>/src/provider-router.mjs
// After the merge: node test/support/nexus-mr1-seed.mjs --write
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { d1, kv } from "../fixtures/mode-shadow.mjs";

export const DEFAULT_ROUTER = fileURLToPath(new URL("../../src/provider-router.mjs", import.meta.url));
export const NOW = Date.parse("2026-11-28T08:14:00Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (hm, day = "2026-11-28") => Date.parse(`${day}T${hm}:00Z`);
const SWITCH_ON = at("00:05");

/** src/index.ts' unrouted /api/* answer (the 404 before PR2 deploys) and the Nexus proxy's 502 (src/index.ts of Nexus). */
export const NOT_FOUND_BODY = { error: "Not found" };
export const PROXY_502_BODY = { error: "proxy_failed" };

export const FILES = {
  "healthy.json": "healthy", "breaker-rollback.json": "rollback", "haiku-near-cap.json": "haikuNear", "haiku-at-cap.json": "haikuCap",
  "beam-exhausted.json": "beamOut", "router-off.json": "off", "empty.json": "empty", "payload-error.json": "payloadError",
  "http-404-today.json": "notFound", "http-502.json": "proxy502"
};

/** The modules of a router checkout: provider-router.mjs and its siblings (the same directory). */
async function modulesOf(routerPath) {
  const dir = dirname(routerPath);
  const url = (f) => pathToFileURL(join(dir, f)).href;
  return {
    router: await import(url("provider-router.mjs")),
    usage: await import(url("ai-usage.mjs")),
    claude: await import(url("claude-shadow.mjs")),
    migration: readFileSync(join(dir, "..", "migrations", "0029_router_calls.sql"), "utf8")
  };
}

/**
 * One role's routed calls, deterministic: `n` calls spread from `from` to `to`; Beam's outcomes by count, then Claude's
 * for the calls Beam did not answer; the rest fall to Workers AI (no row: the router records Beam and Claude only).
 */
function plan({ role, grp, n, from = at("00:10"), to = at("08:10"), beam, claude, lat }) {
  const seq = (counts) => {
    const out = [];
    for (const [k, c] of Object.entries(counts)) for (let i = 0; i < c; i++) out.push(k);
    // A fixed interleave, so each outcome spreads over the day.
    return out.map((k, i) => [((i * 7919) % out.length) + i / 1e6, k]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  };
  const b = seq(beam);
  const c = seq(claude);
  const rows = [];
  let ci = 0;
  for (let i = 0; i < n; i++) {
    const t = Math.round(from + ((to - from) * i) / Math.max(1, n - 1));
    const bo = b[i] ?? "ok";
    rows.push({ t, role, grp, provider: "beam", outcome: bo, lat: lat.beam(i) });
    if (bo !== "ok") {
      const co = c[ci++] ?? "skipped:limit_rpm";
      rows.push({ t: t + 1, role, grp, provider: "claude", outcome: co, lat: lat.claude(i) });
    }
  }
  return rows;
}

const LAT = {
  decision: { beam: (i) => 3200 + ((i * 37) % 9) * 450, claude: (i) => 2100 + ((i * 13) % 7) * 420 },
  text: { beam: (i) => 1400 + ((i * 29) % 8) * 300, claude: (i) => 1800 + ((i * 11) % 6) * 380 }
};
const role = (name, grp, n, beam, claude) => ({ role: name, grp, n, beam, claude, lat: LAT[grp] });
/** The healthy day: [role, group, calls, Beam's outcomes, Claude's outcomes for the rest]. */
const HEALTHY = [
  role("decision_council", "decision", 96, { ok: 75, invalid: 2, timeout: 1, failed: 3, "skipped:limit_rpm": 15 }, { ok: 16, invalid: 1 }),
  role("war_room_conclusion", "decision", 96, { ok: 74, invalid: 3, timeout: 1, "skipped:limit_rpm": 18 }, { ok: 17, invalid: 1 }),
  role("tf_room_conclusion", "decision", 32, { ok: 25, invalid: 1, "skipped:limit_rpm": 6 }, { ok: 6 }),
  role("macro_room_conclusion", "decision", 16, { ok: 13, invalid: 1, failed: 2 }, { ok: 2 }),
  role("news_daily_tldr", "text", 24, { ok: 22, invalid: 1, "skipped:no_time": 1 }, { ok: 1 }),
  role("plain_decision", "text", 96, { ok: 88, invalid: 1, timeout: 2, "skipped:limit_rpm": 5 }, { ok: 4 })
];

/** Writes the rows: tokens on Beam's asked calls (to reach `beamIn` and `beamOut` today), Claude's USD (to reach `usd`). */
async function writeRows(env, m, rows, { beamIn = 2_410_000, beamOut = 296_000, usd = 0.28 } = {}) {
  const ins = env.DB.raw.prepare("INSERT INTO router_calls (at_ms, day, role, grp, provider, model, asked, outcome, reason, latency_ms, tokens_in, tokens_out, usd_micros) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const asked = (r) => !r.outcome.startsWith("skipped");
  const beamAsked = rows.filter((r) => r.provider === "beam" && asked(r));
  const claudeOk = rows.filter((r) => r.provider === "claude" && r.outcome === "ok");
  const share = (total, list, i) => Math.floor(total / Math.max(1, list.length)) + (i === 0 ? total % Math.max(1, list.length) : 0);
  const micros = Math.round(usd * 1e6);
  for (const r of rows) {
    const [outcome, reason] = r.outcome.startsWith("skipped:") ? ["skipped", r.outcome.slice(8)] : [r.outcome, r.outcome === "ok" ? null : r.outcome === "invalid" ? "schema" : r.outcome === "timeout" ? "timeout" : r.outcome === "failed" ? "http_503" : null];
    const bi = beamAsked.indexOf(r), ci = claudeOk.indexOf(r);
    const model = r.provider === "beam" ? "reflection-beam" : m.claude.CLAUDE_MODEL;
    const uMicros = ci >= 0 ? share(micros, claudeOk, ci) : 0;
    ins.run(r.t, new Date(r.t).toISOString().slice(0, 10), r.role, r.grp, r.provider, model, asked(r) ? 1 : 0, outcome, reason,
      asked(r) ? r.lat : null, bi >= 0 ? share(beamIn, beamAsked, bi) : ci >= 0 ? 6200 : 0, bi >= 0 ? share(beamOut, beamAsked, bi) : ci >= 0 ? 380 : 0, uMicros);
    if (ci >= 0) await m.usage.recordAiUsage(env.DB, { source: r.role, model: m.claude.CLAUDE_METER_MODEL, outcome: "ok", prompt: 6200, completion: 380, usdMicros: uMicros, now: r.t });
  }
}

/** engine_decisions: the council's stances today (8 BUY, 6 SELL, 17 WAIT) and in the 7 days before the switch (198, 154, 288). */
function writeCouncil(env) {
  const ins = env.DB.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, stance, decision_json) VALUES (?, ?, ?, NULL)");
  const put = (from, to, counts, tag) => {
    const list = Object.entries(counts).flatMap(([s, c]) => Array(c).fill(s));
    list.forEach((s, i) => ins.run(`${tag}-${i}`, new Date(Math.round(from + ((to - from) * (i + 0.5)) / list.length)).toISOString(), s));
  };
  put(at("00:15"), at("08:00"), { BUY: 8, SELL: 6, WAIT: 17 }, "today");
  put(SWITCH_ON - 7 * DAY + MIN, SWITCH_ON - MIN, { BUY: 198, SELL: 154, WAIT: 288 }, "before");
}

/** FS1's audit rows: the owner's flips (lastSwitchOn reads the last "on"). */
function flip(env, key, to, ms) {
  env.DB.raw.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, 'owner', 'feature_switch', ?)").run(ms, JSON.stringify({ key, from: to === "on" ? "off" : "on", to }));
}

async function freshEnv(m, { decision = "on", text = "on" } = {}) {
  m.router.resetProviderRouterForTests();
  m.usage.resetAiUsageSchemaCacheForTests?.();
  m.claude.resetClaudeShadowSchemaForTests?.();
  const env = { ROUTER_DECISION: decision, ROUTER_TEXT: text, DB: d1(), SIGNAL_CACHE: kv() };
  env.DB.raw.exec(m.migration);
  env.DB.raw.exec("CREATE TABLE omega_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ms INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT)");
  env.DB.raw.exec("CREATE TABLE engine_decisions (decision_key TEXT PRIMARY KEY, bar_close TEXT NOT NULL, stance TEXT NOT NULL, decision_json TEXT)");
  await m.usage.ensureAiUsageSchema(env.DB);
  flip(env, "ROUTER_DECISION", "on", SWITCH_ON);
  flip(env, "ROUTER_TEXT", "on", SWITCH_ON);
  writeCouncil(env);
  return env;
}

/** The route's answer: src/index.ts wraps the read in { status: "ok", … }; JSON round-tripped as the wire does. */
async function read(m, env) {
  return JSON.parse(JSON.stringify({ status: "ok", ...(await m.router.readModelRouter(env, { days: 1, now: NOW })) }));
}

const healthyRows = (over = {}) => HEALTHY.flatMap((r) => plan(over[r.role] ? { ...r, ...over[r.role] } : r));

/** Every fixture body, by FILES' keys. `routerPath`: provider-router.mjs (this branch's once #687 merges, else a checkout's). */
export async function seedModelRouter(routerPath = DEFAULT_ROUTER) {
  const m = await modulesOf(routerPath);
  const out = { notFound: NOT_FOUND_BODY, proxy502: PROXY_502_BODY };

  let env = await freshEnv(m);
  await writeRows(env, m, healthyRows());
  out.healthy = await read(m, env);

  // The breaker and the rollbacks (the KV state the hourly check writes; Telegram told).
  env = await freshEnv(m);
  await writeRows(env, m, healthyRows({
    decision_council: { beam: { ok: 61, invalid: 3, timeout: 1, failed: 3, "skipped:limit_rpm": 28 }, claude: { ok: 27, invalid: 2, "skipped:rolled_back": 6 } },
    war_room_conclusion: { beam: { ok: 58, invalid: 2, timeout: 2, "skipped:limit_rpm": 14, "skipped:rolled_back": 20 }, claude: { ok: 28, invalid: 1, "skipped:breaker_rate_limited": 9 } }
  }), { usd: 0.33 });
  await env.SIGNAL_CACHE.put(m.claude.CLAUDE_BREAKER_KEY, JSON.stringify({ reason: "rate_limited", until_ms: at("08:52"), at: new Date(at("07:52")).toISOString(), timeouts: 0 }));
  await env.SIGNAL_CACHE.put(m.router.ROUTER_ROLLBACK_KEY, JSON.stringify({
    "decision_council|claude": { at: at("07:52"), validity: 0.931, timeout_share: 0, calls: 29, telegram_sent_at: new Date(at("07:52")).toISOString() },
    "war_room_conclusion|beam": { at: at("06:15"), validity: 0.967, timeout_share: 0.026, calls: 76, telegram_sent_at: new Date(at("06:15")).toISOString() },
    "tf_room_conclusion|beam": { at: at("21:40", "2026-11-27"), validity: 0.94, timeout_share: 0, calls: 31, telegram_sent_at: new Date(at("21:40", "2026-11-27")).toISOString() }
  }));
  out.rollback = await read(m, env);

  env = await freshEnv(m);
  await writeRows(env, m, healthyRows(), { usd: 0.85 });
  out.haikuNear = await read(m, env);

  env = await freshEnv(m);
  await writeRows(env, m, healthyRows(), { usd: 1 });
  out.haikuCap = await read(m, env);

  // Beam's input tokens reach xauusd's 6M at 05:20: every later Beam step is skipped with limit_tokens_in.
  env = await freshEnv(m);
  const early = HEALTHY.flatMap((r) => plan({ ...r, n: Math.round(r.n * 0.65), to: at("05:19") }));
  const late = HEALTHY.flatMap((r) => plan({ ...r, n: r.n - Math.round(r.n * 0.65), from: at("05:20"), beam: { [`skipped:limit_tokens_in`]: r.n }, claude: { ok: Math.round((r.n - Math.round(r.n * 0.65)) * 0.55), "skipped:limit_rpm": r.n } }));
  await writeRows(env, m, [...early, ...late], { beamIn: 6_000_000, beamOut: 512_000, usd: 0.62 });
  out.beamOut = await read(m, env);

  // The owner turned both groups off at 07:40: today's earlier routed calls stay in the read's window.
  env = await freshEnv(m, { decision: "off", text: "off" });
  flip(env, "ROUTER_DECISION", "off", at("07:40"));
  flip(env, "ROUTER_TEXT", "off", at("07:40"));
  await writeRows(env, m, HEALTHY.flatMap((r) => plan({ ...r, to: at("07:39") })));
  out.off = await read(m, env);

  env = await freshEnv(m);
  out.empty = await read(m, env);

  // No D1: readModelRouter answers its top-level fields with error "unavailable".
  m.router.resetProviderRouterForTests();
  out.payloadError = await read(m, { ROUTER_DECISION: "on", ROUTER_TEXT: "on", SIGNAL_CACHE: kv() });
  return out;
}

// CLI: `node test/support/nexus-mr1-seed.mjs --write [--router <path to provider-router.mjs>]` rewrites the fixtures.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const i = process.argv.indexOf("--router");
  const routerPath = i > 0 ? process.argv[i + 1] : DEFAULT_ROUTER;
  if (!existsSync(routerPath)) { console.error(`no router module at ${routerPath} (CL1 PR2 not merged? pass --router)`); process.exit(2); }
  const out = await seedModelRouter(routerPath);
  const dir = new URL("../fixtures/nexus-mr1/", import.meta.url);
  for (const [name, key] of Object.entries(FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[key], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).length} fixtures from ${routerPath}`);
}
