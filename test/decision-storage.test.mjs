// DS1 (src/decision-storage.mjs): the stored decision row keeps harmonic_prz.patterns only when they change; readers put
// them back, so the API reads are byte-identical to the live records. In-memory SQLite D1, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { patternsSha, compactRecord, restoreRecord, decisionJsonForStorage, hydrateDecisions } from "../src/decision-storage.mjs";
import { readDecisions, readLatestDecision, resetDecisionSchemaCacheForTests } from "../src/decision-engine.mjs";

function d1({ failOn = null } = {}) {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      if (failOn && sql.includes(failOn)) throw new Error("d1 down");
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
const M15 = 15 * 60_000, T0 = Date.parse("2026-12-07T01:00:00Z");
const keyOf = (i) => `OANDA:XAUUSD:15:${T0 + i * M15 - M15}`;
const closeOf = (i) => new Date(T0 + i * M15).toISOString();
const rows = (w) => Array.from({ length: 12 }, (_, j) => ({ tf: j % 2 ? "4H" : "1H", name: "gartley", direction: "bullish", state: "PRZ_PROJECTED", role: "waypoint", geometry_score: 0.8, prz_width_atr: 0.2 + w + j / 100, distance_to_prz_atr: 3 + w + j / 10, failed: [], confirmed_by: [] }));
// A record shaped like the live one: harmonic_prz in the middle, its patterns last (harmonicPrzTelemetry's order).
const recordOf = (i, w) => ({
  decision_key: keyOf(i), bar_close: closeOf(i), decided_at: closeOf(i), stance: "WAIT", confidence: 0.5, source: "council",
  witnesses: [{ key: "D1", weight: 0.1 }],
  harmonic_prz: { version: "harmonic-prz-v1", mode: "record", applied: false, gate: { timeframes: ["1H", "4H", "1D"] }, micro: {}, counts: { scanned: 12 }, levels: { waypoint: 3, key_level: 0 }, cautions: [], effect: { zones_added: 0 }, patterns: rows(w) },
  summary: "Decision WAIT."
});
async function store(db, rec) {
  await db.prepare("INSERT OR IGNORE INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(rec.decision_key, rec.bar_close, rec.decided_at, rec.stance, rec.confidence, rec.source, await decisionJsonForStorage(db, rec, rec.bar_close)).run();
}
async function envWithRows(widths) {
  const env = { DB: d1() };
  resetDecisionSchemaCacheForTests();
  await readDecisions(env, { limit: 1 }); // the run-time schema (ensureDecisionSchema)
  const recs = widths.map((w, i) => recordOf(i, w));
  for (const r of recs) await store(env.DB, r);
  return { env, recs };
}
const stored = (env) => env.DB.raw.prepare("SELECT decision_key, decision_json FROM engine_decisions ORDER BY bar_close").all();

test("DS1-1 compact then restore is the record byte for byte; a record without harmonic_prz is stored exactly as before", async () => {
  const a = recordOf(0, 0), b = recordOf(1, 0);
  const sha = await patternsSha(a.harmonic_prz.patterns);
  assert.equal(sha, await patternsSha(b.harmonic_prz.patterns));
  assert.notEqual(sha, await patternsSha(recordOf(2, 0.1).harmonic_prz.patterns));
  const full = compactRecord(a, sha, null);
  assert.equal(full.harmonic_prz.patterns_sha, sha);
  assert.equal(JSON.stringify(restoreRecord(full)), JSON.stringify(a));
  const ref = compactRecord(b, sha, { decision_key: a.decision_key, sha, ref: null });
  assert.equal(ref.harmonic_prz.patterns, undefined);
  assert.equal(ref.harmonic_prz.patterns_ref, a.decision_key);
  assert.equal(JSON.stringify(restoreRecord(ref, a.harmonic_prz.patterns)), JSON.stringify(b));
  // The ref follows the previous row's own ref, so it always names a row that holds the rows.
  assert.equal(compactRecord(b, sha, { decision_key: "k-ref-row", sha, ref: a.decision_key }).harmonic_prz.patterns_ref, a.decision_key);
  // No harmonic_prz (HARMONIC_PRZ_LEVEL_MODE off) or no patterns: the JSON as before, no read.
  const plain = { ...a }; delete plain.harmonic_prz;
  const db = d1({ failOn: "engine_decisions" });
  assert.equal(await decisionJsonForStorage(db, plain), JSON.stringify(plain));
  assert.deepEqual(restoreRecord(plain), plain);
});

test("DS1-2 a run of bars: repeats store a ref to the row holding the rows, a change stores them again; the rows shrink", async () => {
  const { env, recs } = await envWithRows([0, 0, 0, 0.1, 0.1, 0]);
  const s = stored(env).map((r) => ({ key: r.decision_key, h: JSON.parse(r.decision_json).harmonic_prz, len: r.decision_json.length }));
  assert.deepEqual(s.map((r) => Boolean(r.h.patterns)), [true, false, false, true, false, true], "rows only when they change");
  assert.deepEqual(s.map((r) => r.h.patterns_ref ?? null), [null, keyOf(0), keyOf(0), null, keyOf(3), null]);
  assert.ok(s.every((r) => typeof r.h.patterns_sha === "string" && r.h.patterns_sha.length === 32));
  // Back to the first rows after a change: a new full row (it compares with the previous decision only).
  assert.equal(s[5].h.patterns_sha, s[0].h.patterns_sha);
  const full = JSON.stringify(recs[1]).length;
  assert.ok(s[1].len < full - JSON.stringify(recs[1].harmonic_prz.patterns).length + 200, `${s[1].len} vs ${full}`);
});

test("DS1-3 readDecisions and readLatestDecision (D1) return the live records byte for byte", async () => {
  const { env, recs } = await envWithRows([0, 0, 0, 0.1, 0.1, 0]);
  const got = await readDecisions(env, { limit: 24 });
  assert.deepEqual(got.map((d) => JSON.stringify(d)), recs.slice().reverse().map((r) => JSON.stringify(r)));
  const { env: e2, recs: r2 } = await envWithRows([0, 0, 0]);
  assert.equal(JSON.stringify(await readLatestDecision(e2)), JSON.stringify(r2[2]), "the D1 fallback restores a ref row");
});

test("DS1-4 never throws: a failing read stores the record whole; a missing ref leaves the record with its ref and no rows", async () => {
  const rec = recordOf(1, 0);
  const broken = { prepare() { throw new Error("d1 down"); } };
  assert.equal(await decisionJsonForStorage(broken, rec), JSON.stringify(rec));
  const sha = await patternsSha(rec.harmonic_prz.patterns);
  const orphan = compactRecord(rec, sha, { decision_key: "gone", sha, ref: null });
  const [out] = await hydrateDecisions(d1(), [orphan]);
  assert.equal(out.harmonic_prz.patterns, undefined);
  assert.equal(out.harmonic_prz.patterns_ref, "gone");
  assert.equal(out.harmonic_prz.patterns_sha, undefined);
  assert.deepEqual(await hydrateDecisions(broken, [rec]), [rec]);
});

// ---------------------------------------------------------------- DS2: the Technical card's confluence stored once
const CONF = { version: "cryptophys.technical-confluence.v1", mode: "record", status: "ok", in_play: { members: [{ part: "harmonics", tf: "1H", id: "1H:bat", dir: 1 }, { part: "zones", tf: null, id: "z1", dir: 1 }], dir: 1, n: 2, m: 0, parts_with: ["harmonics", "zones"], parts_against: [], distance_atr: 0.2, width_atr: 0.5 }, clusters_n: 3, multiplier: 1.25, lean_linear: 0.1, lean_confluence: 0.125, applied: false };
const technicalOf = (conf = CONF) => ({ key: "TECHNICAL", label: "Technical", weight: 0.18, lean: 0.1, side: "NEUTRAL", summary: "trend_tf +0.09", at: "2026-12-08T18:16:35.513Z", parts: { zones: { lean: 0.3, weight: 0.0469, refs: [{ view: "zones", id: "z1" }], key: "KEY_LEVELS" } }, ...(conf ? { confluence: conf } : {}) });
const withTechnical = (i, w, { conf = CONF, top = CONF } = {}) => {
  const r = recordOf(i, w);
  return { ...r, witnesses: [{ key: "D1", weight: 0.1 }, technicalOf(conf), { key: "MACRO", weight: 0.2 }], ...(top ? { technical_confluence: top } : {}) };
};

test("DS2-1 the card's confluence equal to technical_confluence is stored as a ref in its place and restored byte for byte", async () => {
  const { compactConfluence, restoreConfluence, CONFLUENCE_REF } = await import("../src/decision-storage.mjs");
  const rec = withTechnical(0, 0);
  const c = compactConfluence(rec);
  assert.deepEqual(c.witnesses[1].confluence, { ...CONFLUENCE_REF });
  assert.deepEqual(Object.keys(c.witnesses[1]), Object.keys(rec.witnesses[1]), "the key stays in its place");
  assert.equal(c.technical_confluence, rec.technical_confluence);
  assert.ok(JSON.stringify(c).length < JSON.stringify(rec).length - JSON.stringify(CONF).length + 40);
  assert.equal(JSON.stringify(restoreConfluence(JSON.parse(JSON.stringify(c)))), JSON.stringify(rec));
  // Not equal, no top-level copy, or no confluence on the card: the record as it is.
  const differs = withTechnical(0, 0, { conf: { ...CONF, multiplier: 1 } });
  assert.equal(compactConfluence(differs), differs);
  const noTop = withTechnical(0, 0, { top: null });
  assert.equal(compactConfluence(noTop), noTop);
  const noCard = withTechnical(0, 0, { conf: null });
  assert.equal(compactConfluence(noCard), noCard);
  assert.equal(restoreConfluence(rec), rec, "a live record is left alone");
});

test("DS2-2 stored with DS1: readDecisions, readLatestDecision and the parts read return the live records byte for byte", async () => {
  const { decisionPartsOf } = await import("../src/composite-witness.mjs");
  const env = { DB: d1() };
  resetDecisionSchemaCacheForTests();
  await readDecisions(env, { limit: 1 });
  const recs = [0, 0, 0.1, 0.1].map((w, i) => withTechnical(i, w));
  for (const r of recs) await store(env.DB, r);
  const rows = stored(env).map((r) => JSON.parse(r.decision_json));
  assert.ok(rows.every((r) => r.witnesses[1].confluence.$ref === "technical_confluence" && r.technical_confluence.multiplier === 1.25));
  assert.deepEqual(rows.map((r) => Boolean(r.harmonic_prz.patterns)), [true, false, true, false], "DS1 alongside");
  const got = await readDecisions(env, { limit: 24 });
  assert.deepEqual(got.map((d) => JSON.stringify(d)), recs.slice().reverse().map((r) => JSON.stringify(r)));
  const latest = await readLatestDecision(env);
  assert.equal(JSON.stringify(latest), JSON.stringify(recs[3]));
  assert.deepEqual(decisionPartsOf(latest), decisionPartsOf(recs[3]), "GET /api/decision/parts reads the same card");
  assert.equal(decisionPartsOf(latest).technical.confluence.multiplier, 1.25);
});

test("DS2-3 a record without a Technical card or technical_confluence is stored exactly as before", async () => {
  const plain = recordOf(0, 0); delete plain.harmonic_prz;
  assert.equal(await decisionJsonForStorage(d1({ failOn: "engine_decisions" }), plain), JSON.stringify(plain));
  const differs = withTechnical(0, 0, { conf: { ...CONF, applied: true } }); delete differs.harmonic_prz;
  assert.equal(await decisionJsonForStorage(d1({ failOn: "engine_decisions" }), differs), JSON.stringify(differs));
});
