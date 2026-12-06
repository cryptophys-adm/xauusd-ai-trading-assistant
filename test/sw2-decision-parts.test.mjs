// SW2 (owner 2026-12-06: "breakdownnya harus ditampilkan di panel baru fundamental > analysis dan technical > analysis"):
// the read path GET /api/decision/parts, viewer-safe: the latest decision's Macro and Technical cards with their parts, ids,
// words, leans and weights only. Through the real AI Worker route on the gating seed's decision.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decisionPartsOf, slimCompositeCard } from "../src/composite-witness.mjs";
import { TIGHT_ZONES, decisionOf, freshEnv, storeDecision } from "./support/nexus-gating-seed.mjs";

const SAMPLE = JSON.parse(readFileSync(new URL("./fixtures/witness-parts-sample.json", import.meta.url), "utf8"));
const PRICE_FIELD = /"(price|entry|stop|tp1|tp2|market_price|key_levels|low|high|close|open|entry_low|entry_high)"\s*:/;

test("DP-1 decisionPartsOf: the two cards with their parts in the published shape; other fields and other cards left out", () => {
  const d = decisionOf(TIGHT_ZONES, "limit");
  const p = decisionPartsOf(d);
  assert.deepEqual(Object.keys(p), Object.keys(SAMPLE));
  assert.equal(p.witness_rule, d.witness_rule);
  for (const k of ["macro", "technical"]) {
    assert.ok(p[k], k);
    for (const f of Object.keys(p[k])) assert.ok(f in SAMPLE[k], `${k}.${f} is in the published shape`);
  }
  assert.deepEqual(Object.keys(p.macro.parts), Object.keys(SAMPLE.macro.parts));
  assert.deepEqual(Object.keys(p.technical.parts), Object.keys(SAMPLE.technical.parts));
  for (const part of Object.values(p.technical.parts)) for (const f of ["lean", "side", "weight", "status", "counts", "at", "reason", "tf", "refs", "key"]) assert.ok(f in part, f);
  assert.doesNotMatch(JSON.stringify(p), PRICE_FIELD);
  // A record before SW2 has no composite card: both null; no decision at all: null.
  assert.deepEqual(decisionPartsOf({ decision_key: "k", bar_close: "t", witnesses: [{ key: "TREND_TF", lean: 0.2 }] }), { decision_key: "k", bar_close: "t", witness_rule: null, macro: null, technical: null });
  assert.equal(decisionPartsOf(null), null);
});

test("DP-2 the slim card keeps the listed fields only: an unknown field (a price smuggled in) never reaches the viewer; excluded_by stays", () => {
  const card = { key: "TECHNICAL", label: "Technical", role: "r", weight: 0.1, available: true, stale: false, lean: 0.3, side: "BULLISH", counts: true, summary: "s", at: null, entry: 4012.5,
    parts: { patterns: { lean: 0.3, side: "BULLISH", weight: 0.01, share: 1, status: "fresh", counts: true, at: null, reason: "x", tf: ["15m"], key: "TECH_PATTERNS", price: 4010.1, refs: [{ view: "patterns", tf: "15m", id: "double_bottom", lean: 1, excluded_by: "pattern_peaks", low: 4001.2 }] } } };
  const s = slimCompositeCard(card);
  assert.equal("entry" in s, false);
  assert.equal("price" in s.parts.patterns, false);
  assert.deepEqual(s.parts.patterns.refs, [{ view: "patterns", tf: "15m", id: "double_bottom", lean: 1, excluded_by: "pattern_peaks" }]);
});

test("DP-3 the real route: GET /api/decision/parts through the AI Worker, no-store, read only, the latest decision's parts", async () => {
  const { loadWorker } = await import("./support/webhook-harness.mjs");
  const worker = await loadWorker();
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const env = await freshEnv();
  const stored = decisionOf(TIGHT_ZONES, "limit");
  await storeDecision(env, stored);
  const r = await worker.fetch(new Request("https://worker.test/api/decision/parts"), env, ctx);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("cache-control") ?? "", /no-store/);
  const body = await r.json();
  assert.equal(body.status, "ok");
  assert.deepEqual(body.parts, JSON.parse(JSON.stringify(decisionPartsOf(stored))));
  assert.doesNotMatch(JSON.stringify(body), PRICE_FIELD);
  // Not the /api/decision/<key> read: "parts" is not a candle key.
  assert.equal("synthesis" in body, false);
});
