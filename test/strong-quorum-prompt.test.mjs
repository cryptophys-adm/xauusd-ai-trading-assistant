// The council's strong-quorum sentence (owner 2026-12-17, "Draft prompt fix"): on a strong quorum whose side the
// guardrails allow, the council's system message gains STRONG_QUORUM_PROMPT, which says that a confirmation candle not yet
// fired is no reason to WAIT. Prompt only: no quorum, guardrail, threshold, switch or model changes.
import test from "node:test";
import assert from "node:assert/strict";
import * as de from "../src/decision-engine.mjs";
import { createHash } from "node:crypto";
import * as se from "../src/strategy-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as pp from "../src/public-projection.mjs";
import * as pa from "../src/public-analysis.mjs";
import * as pl from "../src/plan-learning.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { zoneScenario } from "./support/zone-types-fixture.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";
import { withoutAtrRangeRatio } from "./support/zone-aim-inert.mjs";
import { undoStrongQuorum } from "./support/strong-quorum-undo.mjs";

const evidenceOf = ({ bull = 0, bear = 0, lean = 0, long = false, short = false } = {}) => ({
  bar_close: "2026-12-16T07:00:00.000Z",
  witnesses: [{ key: "H1", lean }],
  quorum: { bullish_share: bull, bearish_share: bear, neutral_share: Math.max(0, 1 - bull - bear), share_needed_above: 0.6, or_lean_at_least: 0.15, weighted_lean: lean },
  long: { allowed: long }, short: { allowed: short },
  context: { market: {} }
});
const has = (ev) => de.councilMessages(ev)[0].content.includes(de.STRONG_QUORUM_PROMPT);

test("SQ-1 strongQuorumSide: share >= 0.75, lean >= 0.2 toward it and the side allowed, the same for both sides", () => {
  assert.equal(de.STRONG_QUORUM_SHARE, 0.75);
  assert.equal(de.STRONG_QUORUM_LEAN, 0.2);
  assert.equal(de.strongQuorumSide(evidenceOf({ bear: 0.75, lean: -0.2, short: true })), "SELL", "the boundary is inclusive");
  assert.equal(de.strongQuorumSide(evidenceOf({ bull: 0.75, lean: 0.2, long: true })), "BUY");
  assert.equal(de.strongQuorumSide(evidenceOf({ bear: 1, lean: -0.6, short: true })), "SELL");
  assert.equal(de.strongQuorumSide(evidenceOf({ bear: 0.74, lean: -0.6, short: true })), null, "share below 0.75");
  assert.equal(de.strongQuorumSide(evidenceOf({ bear: 0.9, lean: -0.19, short: true })), null, "lean short of 0.2");
  assert.equal(de.strongQuorumSide(evidenceOf({ bear: 0.9, lean: -0.5, short: false })), null, "a side the guardrails block");
  assert.equal(de.strongQuorumSide(evidenceOf({ bull: 0.9, lean: -0.5, long: true })), null, "share and lean disagree");
  assert.equal(de.strongQuorumSide(evidenceOf({ bull: 0.9, lean: 0.5, long: "true" })), null, "allowed must be true itself");
  assert.equal(de.strongQuorumSide({}), null);
  assert.equal(de.strongQuorumSide(null), null);
  assert.equal(de.strongQuorumSide(evidenceOf({ bear: 0.9, lean: null, short: true })), null, "no lean, no strong quorum");
});

test("SQ-2 the sentence is in the system message only on a strong quorum; the evidence message is unchanged", () => {
  const strong = evidenceOf({ bear: 0.8, lean: -0.3, short: true });
  const weak = evidenceOf({ bear: 0.7, lean: -0.3, short: true });
  assert.equal(has(strong), true);
  assert.equal(has(evidenceOf({ bull: 0.8, lean: 0.3, long: true })), true, "and for BUY");
  assert.equal(has(weak), false);
  assert.equal(has(evidenceOf({ bear: 0.8, lean: -0.3, short: false })), false, "not on a blocked side");
  const [sys, user] = de.councilMessages(strong);
  assert.equal(user.content, `EVIDENCE:\n${JSON.stringify(strong)}`, "the evidence (and so decision.council_prompt.evidence_hash) is as before");
  assert.equal(sys.content.split(de.STRONG_QUORUM_PROMPT).length, 2, "once");
  // Removing the sentence gives the system message as it was: the only difference.
  assert.equal(sys.content.replace(`${de.STRONG_QUORUM_PROMPT} `, ""), de.councilMessages({ ...strong, short: { allowed: false } })[0].content, "only the sentence differs");
});

test("SQ-3 the sentence keeps WAIT open for a named reason, names no price, and treats BUY and SELL alike", () => {
  const s = de.STRONG_QUORUM_PROMPT;
  assert.match(s, /unless you name in reasons a concrete reason to wait/);
  assert.match(s, /conflicts/);
  assert.match(s, /high-impact release/);
  assert.match(s, /news/);
  // Owner 2026-12-17 (#1074 review): thin liquidity or no active session, read from the evidence's session block, is a reason to wait.
  assert.match(s, /thin liquidity or no active session \(context\.market\.session\)/);
  assert.match(s, /confirmation candle that has not fired yet is not such a reason/);
  assert.match(s, /BUY and SELL alike/);
  assert.doesNotMatch(s, /\d{3,}\.\d/, "no price-like number");
  assert.doesNotMatch(s, /\bSELL\b(?! alike)/, "no side is favoured: SELL is named only in 'BUY and SELL alike'");
  const sys = de.councilMessages(evidenceOf({ bear: 0.8, lean: -0.3, short: true }))[0].content;
  assert.ok(sys.includes("WAIT is always allowed."), "WAIT stays allowed");
});

test("SQ-4 prompt only: the Omega engine hashes stay c4460dcd / 88a589e8", () => {
  assert.ok(String(ENGINE_CODE_HASH).startsWith("c4460dcd"));
  assert.ok(String(ENGINE_BEHAVIOUR_HASH).startsWith("88a589e8"));
});

test("SQ-5 the only difference on a re-pinned scenario: undo the sentence (and its size in council_prompt) and main's pin comes back", async () => {
  const sha = (v) => createHash("sha256").update(JSON.stringify(withoutAtrRangeRatio(v))).digest("hex");
  const quiet = async (fn) => { const o = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = o; } };
  // test/zone-types.test.mjs Z0-9's scenario: a strong quorum on an allowed side.
  const { run: _run, ...rest } = await quiet(() => zoneScenario({ se, de, ea, pp, pa, pl }, { db: d1, kv, modes: { zoneTypes: "off" } }));
  assert.ok(rest.messages[0].content.includes(de.STRONG_QUORUM_PROMPT), "the scenario's council saw the sentence");
  assert.ok(de.strongQuorumSide(rest.evidence), "its evidence holds a strong quorum");
  assert.equal(sha(rest), "ad7cc32db34da0744bbfe3fb7d7b85c95d6462c4ee295acb30921c9cae6fb6ec", "Z0-9's pin, re-pinned");
  assert.equal(sha(undoStrongQuorum(rest)), "728896d3e7f491385e1ea1e34d1d51844e634d8041770ea917708cee0fd25845", "main's Z0-9 pin (b2b3da99, unchanged through b913e76f)");
});

test("SQ-6 the session block is a named reason to wait, on both sides: the sentence names it once and points at context.market.session", () => {
  const s = de.STRONG_QUORUM_PROMPT;
  assert.equal(s.split("thin liquidity or no active session").length, 2, "named once");
  assert.ok(s.indexOf("thin liquidity") < s.indexOf("A confirmation candle"), "among the reasons to wait, before the candle rule");
  for (const ev of [evidenceOf({ bear: 0.8, lean: -0.3, short: true }), evidenceOf({ bull: 0.8, lean: 0.3, long: true })]) {
    assert.ok(de.councilMessages(ev)[0].content.includes("thin liquidity or no active session (context.market.session)"));
  }
});

test("SQ-7 thin liquidity or no active session in the session block: no strong quorum, so the sentence is absent, BUY and SELL alike", () => {
  const withSession = (ev, session) => ({ ...ev, context: { ...ev.context, market: { ...ev.context.market, session } } });
  const sell = evidenceOf({ bear: 0.9, lean: -0.5, short: true });
  const buy = evidenceOf({ bull: 0.9, lean: 0.5, long: true });
  for (const ev of [sell, buy]) {
    const side = ev === sell ? "SELL" : "BUY";
    // Normal liquidity with an active session: the strong quorum stands and the sentence is there.
    const open = withSession(ev, { market_open: true, active: ["New York"], liquidity: "normal" });
    assert.equal(de.strongQuorumSide(open), side);
    assert.equal(has(open), true);
    // Thin liquidity, no active session, or both: no strong quorum, no sentence; the council answers as before.
    for (const session of [{ active: ["New York"], liquidity: "thin" }, { active: [], liquidity: "normal" }, { active: [], liquidity: "thin" }]) {
      const ev2 = withSession(ev, { market_open: true, ...session });
      assert.equal(de.thinOrNoSession(ev2.context.market.session), true, JSON.stringify(session));
      assert.equal(de.strongQuorumSide(ev2), null, `${side} ${JSON.stringify(session)}`);
      assert.equal(has(ev2), false, `${side} ${JSON.stringify(session)}`);
      assert.equal(de.councilMessages(ev2)[0].content, de.councilMessages(withSession({ ...ev, quorum: { ...ev.quorum, weighted_lean: 0 } }, { market_open: true, ...session }))[0].content, "the system message is the one without a strong quorum");
    }
  }
  // No session block (or not an object): the gate does not apply.
  assert.equal(de.thinOrNoSession(undefined), false);
  assert.equal(de.thinOrNoSession("thin"), false);
  assert.equal(de.thinOrNoSession({ liquidity: "normal" }), false, "no active list given: not 'no active session'");
});
