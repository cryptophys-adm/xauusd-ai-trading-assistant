// Nexus › Shadow testing (workers/xauusd-nexus-dashboard/ui/src/pages/Shadow.tsx): the fixture of
// GET /api/shadow-versions (test/fixtures/nexus-cockpit/shadow/shadow-versions.json) is the route's answer, composed as
// src/index.ts composes it ({ status: "ok", ...readShadowVersions(env, { days: 30, candidates: shadowCandidates(env) }) }),
// from the REAL reader (src/shadow-versions.mjs) over a seeded, in-memory D1 (node:sqlite with the repository's schema
// and migrations) and KV stubs. The page's other body, GET /api/tuning, is test/fixtures/nexus-cockpit/model/tuning.json
// (test/support/nexus-cockpit-model-seed.mjs); this seed is built to agree with it:
//   - the same synthetic market (the 15m drift of nexus-cockpit-model-seed, seed 11) and the same H1 shadow scores
//     (`outcome_scores`, seed 53, replayed bar for bar), so every candidate's discovery, holdout, Holm p and verdict are
//     the ones tuning.json shows (prophet_r37@latch8 not_better, prophet_r37@latch16 and gmi_v12_70@latch16 collecting);
//   - the same Aether pack, stored by the real pullLearnedPack on 2026-11-27 09:00 (two approved grid points), so the
//     route's candidate set (shadowCandidates) and the review dates are the same;
//   - what tuning.json does not need and the shadow view does: the stored per-bar outputs (`shadow_outputs`: stance and
//     the Prophet structure fields, GMI's verdict and gate) of every version over the 30-day window, consistent with the
//     scored stances; the H1 bars (KV, an arbitrary scale) the stuck-state check reads; and the approved local records
//     (`localcalc:*`) the control check compares the last 24 control outputs with (one Prophet R37 drift, three GMI
//     hours without a local record).
// The structure fields come from a small seeded state machine shaped like the Prophet kernel (src/prophet-r37-kernel.mjs:
// neutral d_enc 0 / b_enc 1 / subtype 0, divergences d_enc ±1 / b_enc 2, the ±3 latch with subtypes 1-4, reset on an
// oscillator zero cross or after stateMaxAge bars); a latch candidate is the same stream with its own stateMaxAge.
// Under the real rules no candidate can be better_than_active here without contradicting tuning.json: the only families a
// candidate may run in are prophet_r37 and gmi_v12_70 (TUNING_GRID), and their candidates' states are fixed by it.
// Deterministic: a fixed clock (NOW), seeded generators, no Math.random, `now` passed to every reader call; two runs give
// identical bytes. Regenerate:
//   node test/support/nexus-cockpit-shadow-seed.mjs --write
// No price in the body: outputs are stances and integer state codes, scores are counts and rates. The synthetic bars
// stay inside the KV stub.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readShadowVersions, resetShadowSchemaCacheForTests, resetShadowReadCacheForTests } from "../../src/shadow-versions.mjs";
import { resetOutcomeSchemaCacheForTests, SCORING_VERSION } from "../../src/outcome-scoring.mjs";
import { pullLearnedPack, shadowCandidates, resetAetherPackSchemaCacheForTests } from "../../src/aether-pack.mjs";

/** The page's clock (as nexus-cockpit-model-seed). */
export const NOW = Date.parse("2026-12-11T14:00:00.000Z");
export const DAYS = 30;

const M15 = 15 * 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const BARS_FROM = Date.parse("2026-11-09T00:00:00Z");
const GAP = [Date.parse("2026-11-25T09:00:00Z"), Date.parse("2026-11-25T10:30:00Z")];
const SYMBOL = "OANDA:XAUUSD";
const SERIES_KEY = "market-data:v2:series:" + SYMBOL + "|1h";
const iso = (ms) => new Date(ms).toISOString();
const r4 = (x) => Math.round(x * 10_000) / 10_000;
/** The production candle key of an H1 bar (src/shadow-versions.mjs keyOf). */
const h1Key = (openMs) => `${SYMBOL}:60:${openMs}`;

/** mulberry32 (as nexus-cockpit-model-seed). */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  next.normal = () => { const u = Math.max(1e-12, next()), v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  next.pick = (xs) => xs[Math.floor(next() * xs.length)];
  return next;
}

// ---------------------------------------------------------------- the bindings: an in-memory D1 and KV stubs

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../../schema.sql", import.meta.url), "utf8"));
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(new URL("../../migrations/" + name, import.meta.url), "utf8"));
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
function kv() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })) }; } };
}
function resetModuleState() {
  resetShadowSchemaCacheForTests(); resetShadowReadCacheForTests(); resetOutcomeSchemaCacheForTests(); resetAetherPackSchemaCacheForTests();
}

// ---------------------------------------------------------------- the market (identical to nexus-cockpit-model-seed)

const tradable = (openMs) => { const d = new Date(openMs), wd = d.getUTCDay(), h = d.getUTCHours(); return wd === 6 ? false : wd === 0 ? h >= 22 : wd === 5 ? h < 21 : h !== 21; };
const sessionSigma = (openMs) => { const h = new Date(openMs).getUTCHours(); return h < 7 ? 0.8 : h < 13 ? 1.15 : h < 21 ? 1.35 : 0.7; };

function marketSeries() {
  const r = rng(11);
  const bars = [], drift = new Map();
  let close = 1000, s = 0;
  for (let open = BARS_FROM; open + M15 <= NOW; open += M15) {
    if (!tradable(open)) continue;
    s = 0.975 * s + 0.22 * r.normal();
    const sig = sessionSigma(open), o = close;
    const c = o + sig * (0.24 * s + r.normal());
    const hi = Math.max(o, c) + Math.abs(r.normal()) * 0.45 * sig, lo = Math.min(o, c) - Math.abs(r.normal()) * 0.45 * sig;
    close = c;
    drift.set(open + M15, s);
    if (open >= GAP[0] && open < GAP[1]) continue;
    bars.push({ open_time: iso(open), close_time: iso(open + M15), open: r4(o), high: r4(hi), low: r4(lo), close: r4(c) });
  }
  return { bars, drift };
}

/** The H1 series the shadow cron reads (`market-data:v2:series:OANDA:XAUUSD|1h`), aggregated from the 15m bars. */
function h1Series(m15) {
  const byHour = new Map();
  for (const b of m15) {
    const open = Date.parse(b.open_time), h = open - (open % HOUR);
    const cur = byHour.get(h);
    if (!cur) byHour.set(h, { open_time: iso(h), close_time: iso(h + HOUR), open: b.open, high: b.high, low: b.low, close: b.close });
    else { cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); cur.close = b.close; }
  }
  return [...byHour.values()].filter((b) => Date.parse(b.close_time) <= NOW);
}

// ---------------------------------------------------------------- the Prophet structure stream

const NEUTRAL = Object.freeze({ d_enc: 0, b_enc: 1, subtype: 0 });
const LATCH = Object.freeze({ 1: { d_enc: 3, b_enc: -4 }, 2: { d_enc: -3, b_enc: 3 }, 3: { d_enc: -3, b_enc: 3 }, 4: { d_enc: 3, b_enc: -4 } });

/**
 * One random stream per hour (drawn whatever the state, so every stateMaxAge sees the same events): an oscillator zero
 * cross when the drift changes sign (or a small hazard), a divergence pivot, and its confirmation into a ±3 latch.
 */
function structureEvents(hours, drift) {
  const r = rng(71);
  let prev = 0, osc = 0;
  return hours.map((open) => {
    osc = 0.5 * osc + 0.5 * (drift.get(open + HOUR) ?? 0); // a smoothed oscillator: it crosses zero less often than the drift
    const e = { cross: (prev !== 0 && Math.sign(osc) !== Math.sign(prev)) || r() < 0.01, pivot: r(), side: r(), confirm: r(), trap: r() };
    prev = osc;
    return e;
  });
}
/** The kernel's state machine over the events, with the given latch expiry (the active engine: 50). */
function structureStates(events, stateMaxAge) {
  let st = { ...NEUTRAL }, age = null;
  return events.map((e) => {
    if (e.cross) { st = { ...NEUTRAL }; age = null; }
    // While latched, a pivot does not move the state (the latch is what a candidate expires sooner).
    if (e.pivot < 0.12 && age === null) st = { ...st, d_enc: e.side < 0.5 ? -1 : 1, b_enc: 2 };
    else if ((st.d_enc === 1 || st.d_enc === -1) && e.confirm < 0.3) {
      const subtype = st.d_enc === -1 ? (e.trap < 0.55 ? 1 : 2) : (e.trap < 0.45 ? 3 : 4);
      st = { ...LATCH[subtype], subtype }; age = 0;
    }
    if (age !== null && Math.abs(st.d_enc) === 3) { age += 1; if (age > stateMaxAge) { st = { ...NEUTRAL }; age = null; } }
    return { ...st };
  });
}

// ---------------------------------------------------------------- the seed

/** The response body of GET /api/shadow-versions (days 30) at NOW. */
export async function seedShadow() {
  resetModuleState();
  const env = { DB: d1(), SIGNAL_CACHE: kv(), WEBHOOK_BUFFER: kv() };
  const raw = env.DB.raw;
  const { bars, drift } = marketSeries();
  await env.SIGNAL_CACHE.put(SERIES_KEY, JSON.stringify({ symbol: SYMBOL, timeframe: "1h", candles: h1Series(bars) }));

  // 1. The Aether pack, as nexus-cockpit-model-seed stores it (the review clock starts at the pull).
  const pack = { version: "cryptophys.learned-pack.v1", sha256: createHash("sha256").update("nexus-model-seed-pack").digest("hex"), items: [
    { item_id: "aether.latch16.prophet", version: 1, label: "learned", kind: "param_candidate", audience: { agents: ["council"] }, proposal_id: "prop-0141",
      params: { family: "prophet_r37", values: { stateMaxAge: 16 }, hypothesis: "a 16-bar latch removes most of the stuck time with fewer flips than 8", metric: "paired sign test on H1 outcomes" } },
    { item_id: "aether.latch16.gmi", version: 1, label: "learned", kind: "param_candidate", audience: { agents: ["council"] },
      params: { family: "gmi_v12_70", values: { stateMaxAge: 16 }, hypothesis: "the risk hold clears sooner after a failed breakdown", metric: "paired sign test on H1 outcomes" } }
  ] };
  await pullLearnedPack({ ...env, AETHER: { learnedPack: async () => pack } }, { now: Date.parse("2026-11-27T09:00:00Z") });
  const candidates = await shadowCandidates(env, { now: NOW });
  await readShadowVersions(env, { now: NOW, days: DAYS, candidates, cache: false }); // the schemas

  // 2. The H1 shadow scores, replayed bar for bar as nexus-cockpit-model-seed draws them (same generator, same order),
  //    keyed with the production candle key; each scored stance is remembered for its stored output.
  const tr = rng(53);
  const insertScore = raw.prepare("INSERT INTO outcome_scores (subject, source, timeframe, candle_key, statement_close, stance, result, scoring_version, scored_at) VALUES (?, 'shadow', '60', ?, ?, ?, ?, ?, ?)");
  const scoreOf = (stance, s) => {
    if (stance === "WAIT") return Math.abs(s) > 0.9 && tr() < 0.6 ? "missed_opportunity" : "hit";
    return tr() < 0.12 ? "neutral" : (stance === "BUY" ? 1 : -1) * s + 0.9 * tr.normal() > 0 ? "hit" : "miss";
  };
  const resultOf = (stance, right) => (stance === "WAIT" ? (right ? "hit" : "missed_opportunity") : right ? "hit" : "miss");
  const stanceOf = (s, noise, waitBand) => { const v = s + noise * tr.normal(); return Math.abs(v) < waitBand ? "WAIT" : v > 0 ? "BUY" : "SELL"; };
  const VERSIONS = [
    ["prophet_r37@latch8", null, { flip: 0.08, edge: 0.57 }], ["prophet_r37@latch16", Date.parse("2026-11-27T10:00:00Z"), { flip: 0.06, edge: 0.62 }],
    ["gmi_v12_70@latch16", Date.parse("2026-11-27T10:00:00Z"), { flip: 0.05, edge: 0.55 }]
  ];
  const hours = [], stances = new Map(); // version id -> Map(open -> stance)
  const remember = (id, open, st) => { if (!stances.has(id)) stances.set(id, new Map()); stances.get(id).set(open, st); };
  for (let open = NOW - DAYS * DAY; open + HOUR <= NOW; open += HOUR) {
    if (!tradable(open)) continue;
    const close = open + HOUR, key = h1Key(open), s = drift.get(close) ?? 0;
    const stance = { prophet_r37: stanceOf(s, 0.8, 0.35), prophet_r38: stanceOf(s, 0.6, 1.6), gmi_v12_70: stanceOf(s, 0.8, 1.1) };
    const result = Object.fromEntries(Object.entries(stance).map(([f, st]) => [f, scoreOf(st, s)]));
    const rows = [];
    for (const [id, from, { flip, edge }] of VERSIONS) {
      if (from && open < from) continue;
      const f = id.split("@")[0];
      if (tr() >= flip) { rows.push([id, stance[f], result[f]]); continue; }
      const st = stance[f] === "WAIT" ? (s > 0 ? "BUY" : "SELL") : "WAIT", win = tr() < edge;
      result[f] = resultOf(stance[f], !win);
      rows.push([id, st, resultOf(st, win)]);
    }
    for (const [f, st] of Object.entries(stance)) { insertScore.run(`shadow:${f}@active`, key, iso(close), st, result[f], SCORING_VERSION, iso(close)); remember(`${f}@active`, open, st); }
    for (const [id, st, res] of rows) { insertScore.run(`shadow:${id}`, key, iso(close), st, res, SCORING_VERSION, iso(close)); remember(id, open, st); }
    hours.push(open);
  }

  // 3. The stored outputs of every version: the scored stance and the structure fields of its stateMaxAge (GMI reads the
  //    Prophet R37 structure and adds its re-gated verdict and gate). Computed a few minutes after the bar's close.
  const events = structureEvents(hours, drift);
  const structure = new Map([50, 8, 16].map((n) => [n, structureStates(events, n)]));
  const latchOf = (id) => Number(/@latch(\d+)$/.exec(id)?.[1] ?? 50);
  const gr = rng(89);
  const gmiFields = (st, fields) => {
    const verdict = st === "BUY" ? 3 : st === "SELL" ? -3 : 0;
    const gate = verdict !== 0 ? (gr() < 0.7 ? 2 : 1) : fields.subtype === 1 ? -1 : gr() < 0.5 ? -1 : 1;
    return { ...fields, verdict, gate };
  };
  const insertOutput = raw.prepare("INSERT INTO shadow_outputs (version_id, timeframe, candle_key, close_time, stance, fields_json, computed_at) VALUES (?, '60', ?, ?, ?, ?, ?)");
  const stored = new Map(); // version id -> Map(open -> { stance, fields })
  for (const [id, byOpen] of stances) {
    const fam = id.split("@")[0], series = structure.get(latchOf(id)), out = new Map();
    hours.forEach((open, i) => {
      const st = byOpen.get(open);
      if (!st) return;
      const fields = fam === "gmi_v12_70" ? gmiFields(st, series[i]) : series[i];
      out.set(open, { stance: st, fields });
      insertOutput.run(id, h1Key(open), iso(open + HOUR), st, JSON.stringify(fields), iso(open + HOUR + 4 * 60_000));
    });
    stored.set(id, out);
  }

  // 4. The approved local records of the last 24 control bars (`localcalc:<key>:prophet|gmi`, only the comparable block
  //    the control check reads): Prophet R37 drifted on one bar (a latch that the local engine had already cleared), and
  //    three GMI hours have no local record.
  const last = hours.slice(-24);
  const r37 = stored.get("prophet_r37@active"), r38 = stored.get("prophet_r38@active"), gmi = stored.get("gmi_v12_70@active");
  const dir = (st) => (st === "BUY" ? 1 : st === "SELL" ? -1 : 0);
  const comparableProphet = (o) => ({ direction: dir(o.stance), structure_subtype: o.fields.subtype, d_enc: o.fields.d_enc });
  last.forEach((open, i) => {
    const key = h1Key(open);
    const p37 = comparableProphet(r37.get(open));
    if (i === 9) { p37.structure_subtype = p37.structure_subtype === 0 ? 1 : 0; p37.d_enc = p37.structure_subtype === 0 ? 0 : 3; }
    env.WEBHOOK_BUFFER.m.set(`localcalc:${key}:prophet`, JSON.stringify({ engine: "prophet", candle_key: key, values: { comparable: { prophet_r37_ssot: p37, prophet_r38: comparableProphet(r38.get(open)) } } }));
    if ([4, 13, 20].includes(i)) return;
    const g = gmi.get(open).fields;
    env.WEBHOOK_BUFFER.m.set(`localcalc:${key}:gmi`, JSON.stringify({ engine: "gmi", candle_key: key, values: { comparable: { gmi_v12_70: { verdict: g.verdict, gate: g.gate } } } }));
  });

  // 5. The route's body, as src/index.ts sends it (through JSON, as dashboardJson does).
  const view = await readShadowVersions(env, { days: DAYS, now: NOW, candidates: await shadowCandidates(env, { now: NOW }), cache: false });
  return { shadowVersions: JSON.parse(JSON.stringify({ status: "ok", ...view })) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const dir = fileURLToPath(new URL("../fixtures/nexus-cockpit/shadow/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  const { shadowVersions } = await seedShadow();
  writeFileSync(`${dir}shadow-versions.json`, `${JSON.stringify(shadowVersions, null, 2)}\n`);
  console.log(`wrote ${dir}shadow-versions.json`);
}
