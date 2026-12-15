// Compressed council evidence (src/council-evidence-store.mjs; record only, the replay set): CE-1 the round trip, byte for
// byte; CE-2 a system text stored once, a decision once, the retention prune, never throws; CE-3 runDecisionEngine stores
// exactly the messages the model received when it was asked, and nothing for a skipped council, and the decision is the
// same with or without the tables; CE-4 no switch, no binding, outside ENGINE_CODE.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as ce from "../src/council-evidence-store.mjs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { ENGINE_CODE, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const SYS = "You are the council. Doctrine: wait for the plan.";
const user = (n) => `EVIDENCE:\n${JSON.stringify({ bar_close: "2026-12-14T10:00:00.000Z", quorum: { bullish_share: 0.4 + n / 100 }, note: "é ✓ ünïcode" })}`;
const NOW = Date.parse("2026-12-14T10:00:05Z");

test("CE-1 the round trip: the two messages come back byte for byte, with the hash, the model and the version", async () => {
  ce.resetCouncilEvidenceSchemaForTests();
  const db = d1();
  const messages = [{ role: "system", content: SYS }, { role: "user", content: user(1) }];
  assert.deepEqual(await ce.storeCouncilEvidence(db, { key: "K1", barClose: "2026-12-14T10:00:00.000Z", messages, evidenceHash: "abcd1234", model: "m", now: NOW }), { stored: true });
  const got = await ce.readCouncilEvidence(db, "K1");
  assert.deepEqual(got.messages, messages);
  assert.deepEqual([got.evidence_hash, got.model, got.version, got.bar_close], ["abcd1234", "m", ce.COUNCIL_EVIDENCE_VERSION, "2026-12-14T10:00:00.000Z"]);
  assert.equal(await ce.readCouncilEvidence(db, "nope"), null);
  const row = db.raw.prepare("SELECT user_chars, length(user_gz) AS gz FROM council_evidence").get();
  assert.equal(row.user_chars, user(1).length);
});

test("CE-2 a system text once however many decisions; a decision once; rows past the retention pruned; bad input and a broken DB never throw", async () => {
  ce.resetCouncilEvidenceSchemaForTests();
  const db = d1();
  for (let i = 0; i < 3; i++) await ce.storeCouncilEvidence(db, { key: `K${i}`, barClose: `2026-12-14T1${i}:00:00.000Z`, messages: [{ role: "system", content: SYS }, { role: "user", content: user(i) }], now: NOW + i });
  assert.deepEqual(await ce.storeCouncilEvidence(db, { key: "K0", barClose: "2026-12-14T10:00:00.000Z", messages: [{ role: "system", content: SYS }, { role: "user", content: "other" }], now: NOW }), { stored: false }, "a decision is stored once");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM council_prompt_texts").get().n, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM council_evidence").get().n, 3);
  assert.equal((await ce.readCouncilEvidence(db, "K0")).messages[1].content, user(0), "the first stays");
  // A new system text (another doctrine) is a second row; the prune drops rows older than RETENTION_DAYS.
  const later = NOW + (ce.RETENTION_DAYS + 1) * 86_400_000;
  await ce.storeCouncilEvidence(db, { key: "K9", barClose: new Date(later).toISOString(), messages: [{ role: "system", content: SYS + " v2" }, { role: "user", content: user(9) }], now: later });
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM council_prompt_texts").get().n, 2);
  assert.deepEqual(db.raw.prepare("SELECT decision_key FROM council_evidence").all().map((r) => r.decision_key), ["K9"]);
  for (const bad of [{}, { key: "x", barClose: "y", messages: [] }, { key: "x", barClose: "y", messages: [{ role: "user", content: "u" }] }]) assert.equal((await ce.storeCouncilEvidence(db, bad)).stored, false);
  ce.resetCouncilEvidenceSchemaForTests();
  const broken = { prepare: () => { throw new Error("D1 down"); } };
  const r = await ce.storeCouncilEvidence(broken, { key: "x", barClose: "y", messages: [{ role: "system", content: "s" }, { role: "user", content: "u" }] });
  assert.deepEqual([r.stored, r.reason], [false, "D1 down"]);
});

// The frozen production capture through runDecisionEngine (the harness of test/substitute-gate.test.mjs SG-4).
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - 86_400_000, closeMs = Math.floor(now / 900_000) * 900_000, close = new Date(closeMs).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending", analytics: null });
  const ans = { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "market", target: "tp1", summary: "Decision SELL, the witnesses lean that way.", reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] };
  return async ({ extra = {}, breakStore = false } = {}) => {
    de.resetDecisionSchemaCacheForTests(); ce.resetCouncilEvidenceSchemaForTests();
    const seen = [];
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async (model, input) => { seen.push(input.messages); return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off", ...extra };
    if (breakStore) { const prep = env.DB.prepare.bind(env.DB); env.DB.prepare = (sql) => { if (/council_evidence|council_prompt_texts/.test(sql)) throw new Error("no table"); return prep(sql); }; }
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    const warn = console.warn; console.warn = () => {};
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async () => {} }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_key, decision_json FROM engine_decisions").get().decision_json);
    return { env, stored, seen, key: stored.decision_key };
  };
}

test("CE-3 runDecisionEngine stores the exact first request the model received; a broken store leaves the decision as it was", async () => {
  const run = await captureRun();
  const a = await run();
  assert.ok(a.seen.length >= 1, "the council was asked");
  const got = await ce.readCouncilEvidence(a.env.DB, a.key);
  assert.ok(got, "a row for the decision");
  assert.deepEqual(got.messages, a.seen[0].slice(0, 2), "byte for byte what the model received first");
  assert.equal(got.evidence_hash, a.stored.council_prompt?.evidence_hash, "the record's evidence hash");
  assert.equal(got.model, a.stored.model);
  const b = await run({ breakStore: true });
  const strip = (r) => JSON.parse(JSON.stringify(r, (k, v) => (k === "decided_at" || k === "latency_seconds" ? undefined : v)));
  assert.deepEqual(strip(b.stored), strip(a.stored), "the store never touches the decision");
});

test("CE-4 the hook stores only a council that asked the model; no switch, no binding; outside ENGINE_CODE", async () => {
  const src = readFileSync(new URL("../src/council-evidence-store.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /env\.|AI\.run|fetch\(/, "no env read, no model, no network");
  assert.doesNotMatch(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /COUNCIL_EVIDENCE/);
  assert.equal(Object.keys(ENGINE_CODE).some((k) => /council-evidence|decision-engine/.test(k)), false);
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
  // The hook stores only a council that asked the model: a skipped council (COUNCIL_SKIP_BLOCKED, both sides blocked) has
  // no messages and the guard reads skipped first.
  assert.match(readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8"), /if \(!council\?\.skipped && Array\.isArray\(council\?\.messages\)\) \{\n\s+await storeCouncilEvidence\(/);
});
