import test from "node:test";
import assert from "node:assert/strict";
import {
  LEDGER_ANCHOR_SCHEMA,
  LEDGER_DIGEST_KIND,
  GENESIS_HASH,
  appendChainedEvent,
  verifyLedgerChain,
  canAutoDeployFromChain,
  buildLedgerAnchorReport
} from "../src/quant-ledger-chain.mjs";

test("Q6: appendChainedEvent links events from genesis and verifyLedgerChain detects tampering", async () => {
  const chain = [];
  chain.push(await appendChainedEvent(chain, {
    event_type: "validator.verdict",
    ts_utc: "2026-11-30T01:00:00Z",
    payload: { candidate_id: "amd_distribution", verdict: "PASS", output_sha256: "a".repeat(64) }
  }));
  chain.push(await appendChainedEvent(chain, {
    event_type: "registry.state_changed",
    ts_utc: "2026-11-30T01:05:00Z",
    payload: { candidate_id: "amd_distribution", state: "approved" }
  }));

  assert.equal(chain[0].prev_hash, GENESIS_HASH);
  assert.equal(chain[1].prev_hash, chain[0].event_hash);

  const ok = await verifyLedgerChain(chain);
  assert.equal(ok.valid, true);
  assert.equal(ok.events, 2);
  assert.equal(ok.head_hash, chain[1].event_hash);
  assert.equal(canAutoDeployFromChain(ok), true);

  // Tamper payload on event 0 -> verification fails and blocks auto-deploy
  const tampered = [{ ...chain[0], payload: { ...chain[0].payload, verdict: "FAIL" } }, chain[1]];
  const bad = await verifyLedgerChain(tampered);
  assert.equal(bad.valid, false);
  assert.equal(bad.first_invalid_index, 0);
  assert.equal(bad.reason, "event_hash_mismatch");
  assert.equal(canAutoDeployFromChain(bad), false);

  // Drop event 0 -> seq/prev mismatch
  const truncated = [chain[1]];
  const badSeq = await verifyLedgerChain(truncated);
  assert.equal(badSeq.valid, false);
  assert.equal(badSeq.reason, "seq_mismatch");
});

test("Q6: buildLedgerAnchorReport matches cryptophys-cloud-platform anchor.ts ledger_anchor.v1 contract", async () => {
  const e1 = await appendChainedEvent([], { event_type: "validator.verdict", ts_utc: "2026-11-30T02:00:00Z", payload: { n: 120 } });
  const report = await buildLedgerAnchorReport({ ledger: "quant_verdicts", day: "2026-11-30", chain: [e1] });
  assert.equal(report.kind, LEDGER_DIGEST_KIND);
  assert.equal(report.body.schema, LEDGER_ANCHOR_SCHEMA);
  assert.equal(report.body.ledger, "quant_verdicts");
  assert.equal(report.body.day, "2026-11-30");
  assert.equal(report.body.events, 1);
  assert.equal(report.body.head_hash, e1.event_hash);

  await assert.rejects(() => buildLedgerAnchorReport({ ledger: "BadName", day: "2026-11-30", chain: [e1] }), /invalid_ledger_name/);
  await assert.rejects(() => buildLedgerAnchorReport({ ledger: "quant_verdicts", day: "2026-11-30", chain: [{ ...e1, prev_hash: "f".repeat(64) }] }), /ledger_chain_invalid/);
});
