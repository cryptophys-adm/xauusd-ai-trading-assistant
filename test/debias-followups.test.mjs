// DEBIAS_QUORUM_MODE follow-ups (2026-12-15, after the switch went "on"). DQC-1 the measured matrix: every pair names two
// counting cards, rho >= 0.40, token debias_quorum@2; DQC-2 the shadow-knowledge arm's
// prompt is the live call's (the anti-bias sentence under "on"); DQC-3 the latency flag's thresholds and the hashes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_REDUNDANCY_MATRIX, STALE_LATENCY_WARN_S, STALE_LATENCY_CRITICAL_S, detectDecisionBiases } from "../src/debias-quorum.mjs";
import { witnessCards, councilMessages } from "../src/decision-engine.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("DQC-1 the measured matrix: every redundancy pair names two counting cards, rho >= 0.40; STRATEGY (context only since SW1) never", () => {
  // The counting cards: witnessCards' own (less STRATEGY, which SW1 marks quorum: false), the TECHNICAL composite (built in
  // witnessCards from the technical context) and POSITIONING (withPositioning, src/positioning-lens.mjs).
  const own = witnessCards({ env: {} }).map((c) => c.key);
  assert.ok(own.includes("STRATEGY") && own.includes("STRATEGY_AGENTS"), own.join(","));
  assert.match(read("../src/decision-engine.mjs"), /compositeCard\(\{ key: "TECHNICAL"/);
  assert.match(read("../src/decision-engine.mjs"), /SW1 \(src\/strategy-witness\.mjs\): a card marked quorum: false \(the STRATEGY card, context only\)/);
  assert.match(read("../src/positioning-lens.mjs"), /key: "POSITIONING"/);
  const counting = new Set([...own.filter((k) => k !== "STRATEGY"), "TECHNICAL", "POSITIONING"]);
  for (const pair of Object.keys(DEFAULT_REDUNDANCY_MATRIX)) {
    const [a, b] = pair.split("|");
    assert.ok(counting.has(a) && counting.has(b), `${pair}: both keys must name counting cards (${[...counting].join(",")})`);
    assert.equal(pair, [a, b].sort().join("|"), `${pair}: canonical order`);
  }
  // The measured matrix (owner 2026-12-15: "(b) Matriks terukur"): ten counting pairs, rho >= 0.40, from 2026-12-08..12-15.
  assert.deepEqual(DEFAULT_REDUNDANCY_MATRIX, { "H4|TECHNICAL": 0.61, "H1|M15": 0.56, "M15|TECHNICAL": 0.56, "H4|MACRO": 0.54, "H1|H4": 0.53, "H1|TECHNICAL": 0.51, "H4|POSITIONING": 0.5, "D1|MACRO": 0.49, "MACRO|TECHNICAL": 0.47, "H1|MACRO": 0.46 });
  for (const v of Object.values(DEFAULT_REDUNDANCY_MATRIX)) assert.ok(v >= 0.4 && v < 1, `${v}: measured, at least 0.40`);
  assert.equal(DEFAULT_REDUNDANCY_MATRIX["D1|H4"], undefined, "measured 0.27: below the cut");
  assert.equal(DEFAULT_REDUNDANCY_MATRIX["MACRO|POSITIONING"], undefined, "measured 0.08: below the cut");
});

test("DQC-2 the shadow-knowledge arm builds the live call's prompt: the anti-bias sentence follows DEBIAS_QUORUM_MODE", () => {
  const src = read("../src/decision-engine.mjs");
  const live = src.match(/const base = councilMessages\(evidence, \{ learned, antiBias: (debiasQuorumMode\(env\) === "on") \}\);/);
  const shadow = src.match(/messagesFor: \(_agent, note\) => councilMessages\(evidence, \{ learned: \[base, note\]\.filter\(Boolean\)\.join\("\\n\\n"\) \|\| null, antiBias: (debiasQuorumMode\(env\) === "on") \}\)/);
  assert.ok(live, "the live call");
  assert.ok(shadow, "the shadow arm");
  assert.equal(shadow[1], live[1], "the same rule for both");
  // What the rule controls: the sentence, and nothing else in the system text.
  const ev = { witnesses: [], long: { checks: [] }, short: { checks: [] }, quorum: {} };
  const [withS, withoutS] = [councilMessages(ev, { antiBias: true })[0].content, councilMessages(ev, { antiBias: false })[0].content];
  assert.match(withS, /Anti-bias discipline/);
  assert.doesNotMatch(withoutS, /Anti-bias discipline/);
});

test("DQC-3 the latency flag: warn above 240 s, critical above 300 s, audit only; the engine hashes stand", () => {
  assert.deepEqual([STALE_LATENCY_WARN_S, STALE_LATENCY_CRITICAL_S], [240, 300]);
  assert.match(read("../src/debias-quorum.mjs"), /export const DEBIAS_QUORUM_RULE_TOKEN = "debias_quorum@2";/);
  const flag = (s) => detectDecisionBiases({ latencySec: s }).find((f) => f.code === "stale_latency_risk") ?? null;
  assert.equal(flag(135), null, "the median decision is not flagged");
  assert.equal(flag(240), null);
  assert.equal(flag(241).severity, "warn");
  assert.equal(flag(301).severity, "critical");
  assert.doesNotMatch(flag(301).detail, /DPG-1|120s/);
  assert.match(read("../src/debias-quorum.mjs"), /n = 516/, "the window and n are in the code");
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});
