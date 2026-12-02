// MZ1 / B26: Mizan Probe v1 local 15m port, neutral witness card, Aether policy & parity gates,
// 24-candle mismatch freeze, automatic floor rollback, and owner-requested amend_constitution route.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { buildMizanProbeM15 } from "../local-engines/producer/src/mizan-probe-producer.mjs";
import { computeMizanProbe } from "../local-engines/mizan-probe/src/mizan-probe.mjs";
import {
  MIZAN_BOUNDS,
  MIZAN_DEFAULTS,
  MIZAN_MODES,
  mizanKnobs,
  storeMizanPolicy,
  mizanDoctrineFacts,
  reconcileMizanProbeParity,
  mizanParityState,
  mizanCard,
  mizanFloorStep,
  mizanNow,
  mizanIdentityPinned,
  MIZAN_PINNED_IDENTITY,
  MIZAN_FLOOR_KEY,
  MIZAN_POLICY_KEY,
  mizanWeightsKey,
  mizanFloorHolds,
  resetMizanStateMemoForTests
} from "../src/mizan-witness.mjs";
import { pullOmegaPolicy } from "../src/omega-policy.mjs";
import { withMizanWitness, witnessCards, activeWitnessWeights } from "../src/decision-engine.mjs";
import { groupCompareOptions, DEFAULT_POLICY, compareWithWebhooks, resetSchemaCacheForTests as resetParitySchemaForTests, ensureSchema as ensureParitySchema } from "../src/parity-registry.mjs";
import { ensureLensReadingsSchema, resetLensReadingsSchemaForTests } from "../src/lens-policy.mjs";

function d1() {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}

function kv() {
  const map = new Map();
  return {
    map,
    async get(k, type) {
      const v = map.get(k);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(k, v) { map.set(k, String(v)); },
    async delete(k) { map.delete(k); }
  };
}

function series(n, stepMs, closeEndMs, base = 3900, drift = 0.25) {
  const out = [];
  const start = closeEndMs - n * stepMs;
  for (let i = 0; i < n; i++) {
    const openMs = start + i * stepMs;
    const o = base + Math.sin(i / 7) * 6 + i * drift;
    const c = o + Math.cos(i / 5) * 3 + drift;
    const h = Math.max(o, c) + 2.5;
    const l = Math.min(o, c) - 2.5;
    out.push({
      open_time: new Date(openMs).toISOString(),
      close_time: new Date(openMs + stepMs).toISOString(),
      open: o, high: h, low: l, close: c, volume: 1200 + (i % 9) * 140
    });
  }
  return out;
}

function linearSeries(n, stepMs, closeEndMs, base = 100, step = 0.25) {
  const out = [];
  const start = closeEndMs - n * stepMs;
  for (let i = 0; i < n; i++) {
    const openMs = start + i * stepMs;
    const o = base + i * step;
    const c = o + step;
    out.push({
      open_time: new Date(openMs).toISOString(),
      close_time: new Date(openMs + stepMs).toISOString(),
      open: o, high: Math.max(o, c) + 0.1, low: Math.min(o, c) - 0.1, close: c, volume: 1000
    });
  }
  return out;
}

const CLOSE_MS = Date.parse("2026-12-01T12:15:00.000Z");

function sampleBundle({ dxyDrift = 0.25, usdtDrift = 0.25 } = {}) {
  return {
    timeframes: {
      M5: { candles: series(450, 5 * 60_000, CLOSE_MS, 3950, 0.1) },
      M15: { candles: series(450, 15 * 60_000, CLOSE_MS, 3920, 0.2) },
      H1: { candles: series(450, 60 * 60_000, CLOSE_MS, 3850, 0.3) },
      H4: { candles: series(450, 4 * 60 * 60_000, CLOSE_MS, 3700, 0.4) },
      D1: { candles: series(400, 24 * 60 * 60_000, CLOSE_MS, 3400, 0.6) }
    },
    external_series: {
      "TVC:USOIL": { M15: { candles: linearSeries(100, 15 * 60_000, CLOSE_MS, 70, 0.02) } },
      "TVC:DXY": { H4: { candles: linearSeries(100, 4 * 60 * 60_000, CLOSE_MS, 104, dxyDrift) } },
      "CRYPTOCAP:USDT": { H4: { candles: linearSeries(100, 4 * 60 * 60_000, CLOSE_MS, 120, usdtDrift) } }
    }
  };
}

test("MZ1-1 Mizan Probe 15m port emits all 53 Probe fields + finite net_witness, invariant to Markov & dollar dials", () => {
  const b1 = sampleBundle({ dxyDrift: 0.25, usdtDrift: 0.25 });
  const b2 = sampleBundle({ dxyDrift: -0.25, usdtDrift: -0.25 });
  const r1 = buildMizanProbeM15(b1, { now: CLOSE_MS + 10_000 });
  const r2 = buildMizanProbeM15(b2, { now: CLOSE_MS + 10_000 });

  assert.equal(r1.record.engine, "probe_mizan");
  assert.equal(r1.record.timeframe, "15");
  const hud1 = r1.record.values.comparable.probe_mizan_hud;
  const hud2 = r2.record.values.comparable.probe_mizan_hud;
  assert.equal(Object.keys(hud1).length, 54, "53 Probe HUD fields + net_witness");
  assert.ok(Number.isFinite(hud1.net_witness) && Number.isFinite(hud1.prior_edge));
  // Dollar dial changed macro penalty across b1 vs b2, yet net_witness stays identical ("Versi netral").
  assert.notEqual(hud1.macro, hud2.macro);
  assert.notEqual(hud1.net_raw, hud2.net_raw);
  assert.equal(hud1.net_witness, hud2.net_witness, "net_witness holds Markov & dollar dials neutral");
  assert.equal(hud1.prior_edge, hud2.prior_edge);
  assert.equal(computeMizanProbe(b1).comparable.probe_mizan_hud.net_witness, hud1.net_witness);
});

test("MZ1-2 policy bounds, parity.mizan_before_parity gate, and 24-match mismatch freeze", async () => {
  resetMizanStateMemoForTests();
  const store = kv();
  // Default before Aether sync: parity.mizan_before_parity is false -> awaiting_parity (weight 0).
  const defFacts = await mizanDoctrineFacts({ SIGNAL_CACHE: store }, { now: CLOSE_MS });
  assert.equal(defFacts["parity.mizan_before_parity"], false);
  for (const m of MIZAN_MODES) assert.equal(defFacts[`mizan.de_weight_${m}`], 0.02);
  assert.equal(mizanKnobs("intraday", { parityApproved: false }).weight, 0);
  assert.equal(mizanKnobs("intraday", { parityApproved: false }).weight_source, "awaiting_parity");

  // Out-of-bounds Aether value clamped to MIZAN_BOUNDS; amended parity.mizan_before_parity = true unlocks voting.
  const stored = await storeMizanPolicy({ SIGNAL_CACHE: store }, {
    doctrine: {
      version: "doc-sha-1",
      rules: [
        {
          id: "mizan_witness",
          anchors: [
            { fact: "mizan.de_weight_intraday", value: 0.09 },
            { fact: "mizan.de_weight_scalp", value: 0.03 },
            { fact: "mizan.score_floor", value: 0.75 },
            { fact: "mizan.score_window", value: 999 },
            { fact: "mizan.min_readings", value: 5 }
          ]
        },
        {
          id: "parity_trust_only",
          anchors: [{ fact: "parity.mizan_before_parity", value: true }]
        }
      ]
    }
  }, { now: CLOSE_MS });
  assert.equal(stored.values["mizan.de_weight_intraday"], MIZAN_BOUNDS["mizan.de_weight_intraday"].max);
  assert.equal(stored.values["mizan.score_floor"], MIZAN_BOUNDS["mizan.score_floor"].max);
  assert.equal(stored.values["mizan.score_window"], MIZAN_BOUNDS["mizan.score_window"].max);
  assert.equal(stored.values["mizan.min_readings"], MIZAN_BOUNDS["mizan.min_readings"].min);

  const liveFacts = await mizanDoctrineFacts({ SIGNAL_CACHE: store }, { now: CLOSE_MS });
  assert.equal(liveFacts["parity.mizan_before_parity"], true);

  // Active before parity when parity.mizan_before_parity === true and not frozen.
  const kLive = mizanKnobs("scalp", { policy: stored, parityApproved: false, parityFrozen: false, parityRunning: true, identityPinned: true });
  assert.equal(kLive.weight, 0.03);
  assert.equal(kLive.active, true);
  assert.equal(kLive.weight_source, "aether_before_parity");

  // Mismatch freezes weight at 0 until 24 consecutive matches earn approval.
  const kFrozen = mizanKnobs("scalp", { policy: stored, parityApproved: false, parityFrozen: true, parityRunning: true, identityPinned: true });
  assert.equal(kFrozen.weight, 0);
  assert.equal(kFrozen.active, false);
  assert.equal(kFrozen.weight_source, "parity_mismatch_freeze");
});

test("MZ1-3 withMizanWitness scales other witnesses by 1 - w and never emits action_label or prices", () => {
  const baseCards = witnessCards({ env: { GLOBAL_DECISION_WEIGHTED: "false" } });
  const sumBefore = baseCards.reduce((s, c) => s + c.weight, 0);
  assert.ok(Math.abs(sumBefore - 1) < 1e-3);

  const w = 0.02;
  const reading = { candle_time: "2026-12-01T12:00:00.000Z", close_time: "2026-12-01T12:15:00.000Z", close_ms: CLOSE_MS, net_witness: 0.42, prior_edge: 0.30, stale: false };
  const withMiz = withMizanWitness(baseCards, { knobs: { active: true, weight: w }, reading });
  const miz = withMiz.find((c) => c.key === "MIZAN");
  assert.ok(miz);
  assert.equal(miz.weight, w);
  assert.equal(miz.side, "BULLISH");
  const total = withMiz.reduce((s, c) => s + c.weight, 0);
  assert.ok(Math.abs(total - 1) < 1e-3, `weights sum to 1 (got ${total})`);
  assert.doesNotMatch(JSON.stringify(miz), /action_label|sniper|override|veto|safe mode|entry|stop|target|\d{4}\.\d/i);

  const cardOff = mizanCard(reading, { weight: 0, knobs: { active: false } });
  assert.equal(cardOff.available, false);
});

test("MZ1-4 auto-floor drops weight to 0 in all modes below 0.45 once >= 40 readings; newer doctrine lifts it", async () => {
  resetLensReadingsSchemaForTests();
  resetMizanStateMemoForTests();
  const db = d1();
  const store = kv();
  await ensureLensReadingsSchema(db);
  await storeMizanPolicy({ SIGNAL_CACHE: store }, {
    doctrine: {
      version: "doc-v1",
      rules: [
        { id: "mizan_witness", anchors: MIZAN_MODES.map((m) => ({ fact: `mizan.de_weight_${m}`, value: 0.03 })) },
        { id: "parity_trust_only", anchors: [{ fact: "parity.mizan_before_parity", value: true }] }
      ]
    }
  }, { now: CLOSE_MS });

  // 39 misses (< 40 min_readings): never floors yet.
  for (let i = 0; i < 39; i++) {
    await db.prepare("INSERT INTO lens_readings (id, lens, kind, at_ms, mode, side, outcome, scored_ms) VALUES (?, 'mizan', 'witness', ?, 'intraday', 1, 'miss', ?)")
      .bind(`mizan:${CLOSE_MS + i * 900_000}`, CLOSE_MS + i * 900_000, CLOSE_MS).run();
  }
  const notYet = await mizanFloorStep({ DB: db, SIGNAL_CACHE: store }, { now: CLOSE_MS + 100 });
  assert.equal(notYet.floored, false);

  // Add 1 more miss (16 hits / 24 misses later? here 40 misses -> 0.0 < 0.45): trips floor!
  await db.prepare("INSERT INTO lens_readings (id, lens, kind, at_ms, mode, side, outcome, scored_ms) VALUES (?, 'mizan', 'witness', ?, 'intraday', 1, 'miss', ?)")
    .bind(`mizan:${CLOSE_MS + 39 * 900_000}`, CLOSE_MS + 39 * 900_000, CLOSE_MS).run();

  const events = [];
  const telegrams = [];
  const tripped = await mizanFloorStep({ DB: db, SIGNAL_CACHE: store }, {
    now: CLOSE_MS + 200,
    notify: async (t) => { telegrams.push(t); },
    log: async (action, detail) => { events.push({ action, detail }); }
  });
  assert.equal(tripped.floored, true);
  assert.equal(tripped.dropped, true);
  assert.equal(events[0].action, "mizan_weight_floor");
  assert.equal(telegrams.length, 1);
  assert.doesNotMatch(telegrams[0], /\d{4}\.\d|entry|stop|target/i);

  // Every mode drops to 0 in doctrineFacts and knobs.
  const factsAfter = await mizanDoctrineFacts({ SIGNAL_CACHE: store }, { now: CLOSE_MS + 300 });
  for (const m of MIZAN_MODES) assert.equal(factsAfter[`mizan.de_weight_${m}`], 0);

  // Newer Aether doctrine sha lifts the floor.
  await storeMizanPolicy({ SIGNAL_CACHE: store }, {
    doctrine: {
      version: "doc-v2",
      rules: [{ id: "mizan_witness", anchors: MIZAN_MODES.map((m) => ({ fact: `mizan.de_weight_${m}`, value: 0.02 })) }]
    }
  }, { now: CLOSE_MS + 5000 });
  const lifted = await mizanDoctrineFacts({ SIGNAL_CACHE: store }, { now: CLOSE_MS + 6000 });
  assert.equal(lifted["mizan.de_weight_intraday"], 0.02);
});

test("MZ1-5 reconcileMizanProbeParity tracks probe_mizan_witness_m15 matches, mismatch freeze, and 24-candle recovery", async () => {
  const db = d1();
  const buf = kv();
  const sig = kv();
  const b = sampleBundle();
  const built = buildMizanProbeM15(b, { now: CLOSE_MS + 10_000 });
  // The comparison runs only while webhooks are ingested (WEBHOOK_INGEST "on", S3's rollback; F6).
  const env = { DB: db, WEBHOOK_BUFFER: buf, SIGNAL_CACHE: sig, WEBHOOK_INGEST: "on" };

  const putBar = async (idx, hookPatch = {}) => {
    const k = `OANDA:XAUUSD:15:${1796126400000 + idx * 900_000}`;
    const rec = { ...built.record, candle_key: k };
    const c = rec.values.candle;
    const h = rec.values.comparable.probe_mizan_hud;
    await buf.put(`localcalc-observed:${k}:probe_mizan`, JSON.stringify(rec));
    await buf.put(`candle:${k}:probe_mizan_hud`, JSON.stringify({ ...c, net_witness: h.net_witness, prior_edge: h.prior_edge, ...hookPatch }));
    return reconcileMizanProbeParity(env, k, { now: CLOSE_MS + idx * 1000 });
  };

  // Mismatch freezes even after prior matches
  await putBar(0);
  const bad = await putBar(1, { net_witness: 9.99 });
  assert.equal(bad.status, "mismatch");
  const stFrozen = await mizanParityState(db);
  assert.equal(stFrozen.approved, false);
  assert.equal(stFrozen.frozen, true);

  // 24 consecutive matches earn approval and unfreeze
  for (let i = 2; i < 26; i++) await putBar(i);
  const stApproved = await mizanParityState(db);
  assert.equal(stApproved.approved, true);
  assert.equal(stApproved.frozen, false);
  assert.equal(stApproved.consecutive_matches, 24);
});

test("MZ1-6 POST /api/doctrine/owner-amendment enforces owner_only and forwards owner-requested amend_constitution", async () => {
  const { handle: omegaHandle, resetKeyCacheForTests } = await import("../workers/xauusd-omega/src/omega.mjs");
  resetKeyCacheForTests();
  const TEAM = "cryptophys.cloudflareaccess.com", AUD = "a".repeat(64), NOW_S = 1_796_200_000, OWNER = "owner-sub-mz1";
  const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const enc = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  const certsFetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  const makeJwt = async (claims) => {
    const head = enc({ alg: "RS256", kid: "k1" }), body = enc({ iss: `https://${TEAM}`, aud: [AUD], exp: NOW_S + 600, ...claims });
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
  };

  const rpcCalls = [];
  const env = {
    ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_ACCESS_SUB: OWNER,
    OMEGA: {
      async overview() { return {}; },
      async requestOwnerAmendment(input) {
        rpcCalls.push(input);
        return { ok: true, status: "pending_owner", action: "amend_constitution", proposal_id: "cns_1234" };
      }
    }
  };
  const ownerToken = await makeJwt({ email: "owner@example.com", sub: OWNER });
  const guestToken = await makeJwt({ email: "guest@example.com", sub: "guest-sub" });
  const post = (token, body, extra = {}) => omegaHandle(
    new Request("https://omega.cryptophys.work/api/doctrine/owner-amendment", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "cf-access-jwt-assertion": token, origin: "https://omega.cryptophys.work", "content-type": "application/json", ...extra }
    }),
    env,
    { fetchImpl: certsFetch, now: NOW_S }
  );

  // Non-owner -> 403
  assert.equal((await post(guestToken, { fact: "parity.mizan_before_parity", value: true })).status, 403);
  assert.equal(rpcCalls.length, 0);

  // Invalid non-boolean value -> 400
  assert.equal((await post(ownerToken, { fact: "parity.mizan_before_parity", value: "true" })).status, 400);

  // Valid owner request -> forwards to OMEGA.requestOwnerAmendment
  const okRes = await post(ownerToken, { fact: "parity.mizan_before_parity", value: true, reason: "Enable before parity" });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.status, "pending_owner");
  assert.equal(body.action, "amend_constitution");
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fact, "parity.mizan_before_parity");
  assert.equal(rpcCalls[0].value, true);
  assert.equal(rpcCalls[0].actor_sub, OWNER);
});

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const mizanOverview = (version = "aether.canon.doctrine.v2", weight = 0.02) => ({
  doctrine: {
    version,
    rules: [
      { id: "mizan_witness", anchors: MIZAN_MODES.map((m) => ({ fact: `mizan.de_weight_${m}`, value: weight })) },
      { id: "parity_trust_only", anchors: [{ fact: "parity.mizan_before_parity", value: true }] }
    ]
  }
});

test("MZ1-F1 the identity pin holds the weight at 0 for an unpinned or unknown Probe port, parity approval included", async () => {
  assert.ok(MIZAN_PINNED_IDENTITY, "probe_mizan is pinned in the frozen identity table");
  const pinned = { source_hash: MIZAN_PINNED_IDENTITY.source_hash, implementation_hash: MIZAN_PINNED_IDENTITY.implementation_hash };
  assert.equal(mizanIdentityPinned(pinned), true);
  assert.equal(mizanIdentityPinned({ ...pinned, source_hash: pinned.source_hash.toUpperCase() }), true);
  assert.equal(mizanIdentityPinned({ ...pinned, implementation_hash: "0".repeat(64) }), false);
  assert.equal(mizanIdentityPinned({ net_witness: 0.4, prior_edge: 0.3 }), false, "a reading without hashes is unpinned");
  assert.equal(mizanIdentityPinned(null), false);

  const policy = { values: { "mizan.de_weight_intraday": 0.02, "parity.mizan_before_parity": true }, doctrine_sha: SHA_A, pulled_at: new Date(CLOSE_MS).toISOString() };
  // Before parity, the switch on, no mismatch: an unpinned port still gets 0.
  const off = mizanKnobs("intraday", { policy, identityPinned: false });
  assert.equal(off.weight, 0);
  assert.equal(off.active, false);
  assert.equal(off.weight_source, "identity_unpinned");
  // Even a parity approval (a stale registry row) does not bypass the pin.
  assert.equal(mizanKnobs("intraday", { policy, parityApproved: true, identityPinned: false }).weight, 0);
  // Default (a caller that does not check the identity) is closed.
  assert.equal(mizanKnobs("intraday", { policy }).weight, 0);
  // Pinned but the parity group is not running (the state since S3): the canon exception gives no weight.
  const notRunning = mizanKnobs("intraday", { policy, identityPinned: true });
  assert.equal(notRunning.weight, 0);
  assert.equal(notRunning.weight_source, "parity_not_running");
  assert.equal(notRunning.parity_running, false);
  assert.equal(notRunning.identity_pinned, true);
  // Running but unpinned: still 0 (the pin is an extra fail-closed layer).
  assert.equal(mizanKnobs("intraday", { policy, parityRunning: true, identityPinned: false }).weight_source, "identity_unpinned");
  // Pinned and the group runs alongside: it votes before parity.
  const on = mizanKnobs("intraday", { policy, parityRunning: true, identityPinned: true });
  assert.equal(on.weight, 0.02);
  assert.equal(on.weight_source, "aether_before_parity");
  assert.equal(on.identity_pinned, true);
  // The floor still wins over everything.
  assert.equal(mizanKnobs("intraday", { policy, floor: { at_ms: CLOSE_MS + 1, doctrine_sha: SHA_A }, identityPinned: true }).weight_source, "floor_rollback");

  // The real producer's record is the pinned identity, and the stored reading carries its hashes (no prices).
  const built = buildMizanProbeM15(sampleBundle(), { now: CLOSE_MS + 10_000 });
  const buf = kv(), sig = kv();
  const k = "OANDA:XAUUSD:15:1796126400000";
  await buf.put(`localcalc-observed:${k}:probe_mizan`, JSON.stringify({ ...built.record, candle_key: k }));
  await reconcileMizanProbeParity({ WEBHOOK_BUFFER: buf, SIGNAL_CACHE: sig }, k, { now: CLOSE_MS });
  const reading = await mizanNow({ SIGNAL_CACHE: sig }, { now: 1796126400000 + 15 * 60_000 + 60_000 });
  assert.ok(reading, "the reading is stored without any webhook");
  assert.equal(mizanIdentityPinned(reading), true, "the shipped Probe port matches its pinned identity");
  assert.deepEqual(Object.keys(reading).sort(), ["candle_key", "candle_time", "close_ms", "close_time", "computed_at", "implementation_hash", "net_witness", "prior_edge", "source_hash", "stale"].sort());
});

test("MZ1-F2 the floor is anchored to the Mizan weight facts (A2): same weights hold under any sha, new weights lift, a floor without a key re-anchors (A3)", async () => {
  resetMizanStateMemoForTests();
  const store = kv();
  const env = { SIGNAL_CACHE: store };
  // The effective sha is still stored with the policy (it wins over the overview's fixed doctrine.version).
  const p1 = await storeMizanPolicy(env, mizanOverview(), { now: CLOSE_MS, doctrineSha: SHA_A });
  assert.equal(p1.doctrine_sha, SHA_A);

  // A floor trips while the weights are 0.02 in every mode.
  await store.put(MIZAN_FLOOR_KEY, JSON.stringify({ at_ms: CLOSE_MS + 1000, doctrine_sha: SHA_A, weights_key: mizanWeightsKey(p1.values), score: 0.3, n: 40 }));
  resetMizanStateMemoForTests();
  await storeMizanPolicy(env, mizanOverview(), { now: CLOSE_MS + 3_600_000, doctrineSha: SHA_A });
  assert.equal((await mizanDoctrineFacts(env, { now: CLOSE_MS + 3_600_001 }))["mizan.de_weight_intraday"], 0, "same doctrine: the floor holds");
  // An unrelated amendment moves the effective sha, not the Mizan weights: the floor still holds (A2).
  await storeMizanPolicy(env, mizanOverview(), { now: CLOSE_MS + 7_200_000, doctrineSha: SHA_B });
  assert.equal((await mizanDoctrineFacts(env, { now: CLOSE_MS + 7_200_001 }))["mizan.de_weight_intraday"], 0, "an unrelated amendment does not lift it");
  // The council moves the Mizan weights: the floor lifts.
  await storeMizanPolicy(env, mizanOverview("aether.canon.doctrine.v2", 0.03), { now: CLOSE_MS + 10_800_000, doctrineSha: "c".repeat(64) });
  assert.equal((await mizanDoctrineFacts(env, { now: CLOSE_MS + 10_800_001 }))["mizan.de_weight_intraday"], 0.03, "a newer value for this witness lifts it");

  // A floor written before A2 (no weights_key: the version string, or no sha at all) re-anchors and keeps holding.
  for (const legacySha of ["aether.canon.doctrine.v2", null]) {
    resetMizanStateMemoForTests();
    const legacy = kv();
    const envL = { SIGNAL_CACHE: legacy };
    await legacy.put(MIZAN_FLOOR_KEY, JSON.stringify({ at_ms: CLOSE_MS + 1000, doctrine_sha: legacySha, score: 0.3, n: 40 }));
    assert.equal(mizanFloorHolds({ policy: { values: { "mizan.de_weight_intraday": 0.02 }, doctrine_sha: SHA_A, pulled_at: new Date(CLOSE_MS + 3_600_000).toISOString() }, floor: JSON.parse(await legacy.get(MIZAN_FLOOR_KEY)) }), true, "without a key it holds");
    await storeMizanPolicy(envL, mizanOverview(), { now: CLOSE_MS + 3_600_000, doctrineSha: SHA_A });
    const reanchored = JSON.parse(await legacy.get(MIZAN_FLOOR_KEY));
    assert.equal(reanchored.weights_key, mizanWeightsKey({ "mizan.de_weight_scalp": 0.02, "mizan.de_weight_intraday": 0.02, "mizan.de_weight_swing": 0.02, "mizan.de_weight_range": 0.02 }));
    assert.equal(reanchored.at_ms, CLOSE_MS + 1000);
    assert.equal((await mizanDoctrineFacts(envL, { now: CLOSE_MS + 3_600_001 }))["mizan.de_weight_intraday"], 0, "not lifted by the re-anchoring pull");
    await storeMizanPolicy(envL, mizanOverview("aether.canon.doctrine.v2", 0.03), { now: CLOSE_MS + 7_200_000, doctrineSha: SHA_B });
    assert.equal((await mizanDoctrineFacts(envL, { now: CLOSE_MS + 7_200_001 }))["mizan.de_weight_intraday"], 0.03);
  }
});

test("MZ1-F2b the hourly pull passes the pack's effective sha to the Mizan policy", async () => {
  resetMizanStateMemoForTests();
  const store = kv();
  const env = {
    SIGNAL_CACHE: store,
    AETHER: { async omegaPolicy() { return { version: "aether.omega-policy.v1", doctrine_sha: SHA_A, values: { risk_pct: 0.5 } }; } },
    AETHER_READER: { async overview() { return mizanOverview(); } }
  };
  const r = await pullOmegaPolicy(env, { now: CLOSE_MS });
  assert.equal(r.status, "pulled");
  const policy = JSON.parse(await store.get(MIZAN_POLICY_KEY));
  assert.equal(policy.doctrine_sha, SHA_A, "not the overview's fixed doctrine.version");
});

test("MZ1-F1b the parity group runs alongside only while its registry row was updated within 2 hours", async () => {
  resetParitySchemaForTests();
  const db = d1();
  const none = await mizanParityState(db, { now: CLOSE_MS });
  assert.equal(none.running, false, "no table: not running, and no DDL on the decision path (F6)");
  await ensureParitySchema(db);
  const insert = (updatedIso) => db.prepare("INSERT OR REPLACE INTO engine_parity_registry (engine, source_hash, implementation_hash, status, consecutive_matches, total_mismatches, first_seen_at, updated_at) VALUES ('probe_mizan_witness_m15', 'a', 'b', 'candidate', 3, 0, ?, ?)").bind(updatedIso, updatedIso).run();
  await insert(new Date(CLOSE_MS - 30 * 60_000).toISOString());
  const fresh = await mizanParityState(db, { now: CLOSE_MS });
  assert.equal(fresh.running, true);
  assert.equal(fresh.approved, false);
  await insert(new Date(CLOSE_MS - 3 * 3_600_000).toISOString());
  const stale = await mizanParityState(db, { now: CLOSE_MS });
  assert.equal(stale.running, false, "a row not updated for 3 hours is not running alongside");
  // A row from the future (clock skew beyond a minute) does not count.
  await insert(new Date(CLOSE_MS + 10 * 60_000).toISOString());
  assert.equal((await mizanParityState(db, { now: CLOSE_MS })).running, false);
});

test("MZ1-F1c assess(): before parity with the group not running, no MIZAN card, and the assessment says why", async () => {
  const { assess } = await import("../src/decision-engine.mjs");
  const CLOSE = "2026-11-09T13:15:00.000Z";
  const NOW = Date.parse(CLOSE) + 70_000;
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: CLOSE, stale: false });
  const base = {
    inputs: { calendar: { events: [] } },
    strategy: { decision: "WAIT", state: "SETUP_READY", direction: "LONG", confidence: 0.6, alignment: 0.5, headline: "The long setup is ready.", price: 4000, atr_h1: 10, key_levels: { zones: [] }, plan: { at_level: true } },
    global: { timeframes: [row("D1", 0.5), row("H4", 0.4), row("H1", 0.3), row("M15", 0.35, "BUY"), row("NEWS", 0.2), row("MACRO", 0.1)] },
    correlations: null, regime: "normal-trending", positioning: null, liquidity: null
  };
  const env = { GLOBAL_DECISION_WEIGHTED: "true", TRADING_MODE: "intraday", COUNCIL_KNOBS: {}, ROOM_CORRIDOR_ATR: 1 };
  const policy = { values: { "mizan.de_weight_intraday": 0.02, "parity.mizan_before_parity": true }, doctrine_sha: SHA_A, pulled_at: CLOSE };
  const reading = { close_ms: NOW - 60_000, close_time: CLOSE, net_witness: 0.5, prior_edge: 0.4, stale: false };

  const blocked = assess({ ...base, mizan: { knobs: mizanKnobs("intraday", { policy, identityPinned: true }), reading: null } }, { now: NOW, env });
  assert.ok(!blocked.cards.some((c) => c.key === "MIZAN"));
  assert.deepEqual(blocked.mizan, { weight: 0, source: "parity_not_running", mode: "intraday", lean: null, stale: null, identity_pinned: true, parity_running: false });

  // Awaiting parity (the default): nothing added, as before this change.
  const awaiting = assess({ ...base, mizan: { knobs: mizanKnobs("intraday", {}), reading: null } }, { now: NOW, env });
  assert.equal(awaiting.mizan, undefined);

  // Running and pinned: the card votes and the assessment carries both flags.
  const voting = assess({ ...base, mizan: { knobs: mizanKnobs("intraday", { policy, parityRunning: true, identityPinned: true }), reading } }, { now: NOW, env });
  assert.ok(voting.cards.some((c) => c.key === "MIZAN"));
  assert.equal(voting.mizan.weight, 0.02);
  assert.equal(voting.mizan.identity_pinned, true);
  assert.equal(voting.mizan.parity_running, true);
});
