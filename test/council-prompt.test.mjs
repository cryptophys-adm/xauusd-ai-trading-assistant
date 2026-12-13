// Council doctrine dedup + Step A (owner 2026-12-13, "bangun opsi a"): the council's evidence message no longer repeats
// context.doctrine (the system message keeps it, byte for byte), and each decision records the prompt's size per block
// (decision.council_prompt, record only). CP-2 proves on main 738960c's room scenario that these are the only two
// differences: undoing them gives main's pinned hash exactly.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import { ENGINE_CODE, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { roomScenario } from "./support/room-waive-fixture.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const PRICE_LIKE = /\d{3,}\.\d/;
const quiet = async (fn) => { const o = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = o; } };
const DOCTRINE = "ACTIVE SYSTEM DOCTRINE (enforced by Cerebrum Consensus & Aether Knowledge Council):\nConstitutional Invariants:\n- a: rule";
const evidenceOf = (over = {}) => ({ bar_close: "2026-12-01T10:00:00.000Z", witnesses: [{ key: "H1", lean: 0.4 }], quorum: { bullish_share: 0.6 }, long: { allowed: true }, short: { allowed: false }, context: { market: { x: 1 }, previous_decision: null, doctrine: DOCTRINE }, ...over });
const userEvidence = (msgs) => JSON.parse(msgs[1].content.replace(/^EVIDENCE:\n/, ""));

test("CP-1 the evidence message drops only context.doctrine (key order kept); the system message keeps the doctrine word for word; no prompt cites it", () => {
  const ev = evidenceOf();
  const out = de.councilEvidenceForPrompt(ev);
  assert.deepEqual(Object.keys(out), Object.keys(ev));
  assert.deepEqual(Object.keys(out.context), ["market", "previous_decision"]);
  assert.equal(ev.context.doctrine, DOCTRINE, "the evidence object itself is untouched");
  assert.equal(de.councilEvidenceForPrompt(evidenceOf({ context: { market: 1 } })).context.market, 1);
  const noCtx = { bar_close: "x" };
  assert.equal(de.councilEvidenceForPrompt(noCtx), noCtx);
  const msgs = de.councilMessages(ev);
  assert.ok(msgs[0].content.endsWith(`\n\n${DOCTRINE}`), "the system message ends with the doctrine, as before");
  assert.equal(msgs[0].content.split(DOCTRINE).length, 2, "the doctrine once in the system message");
  assert.doesNotMatch(msgs[1].content, /ACTIVE SYSTEM DOCTRINE/);
  assert.equal(msgs[1].content, `EVIDENCE:\n${JSON.stringify({ ...ev, context: { market: { x: 1 }, previous_decision: null } })}`);
  // Nothing in the council's instructions tells it to read the doctrine from the evidence.
  const src = readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8");
  const prompt = src.slice(src.indexOf("export function councilMessages"), src.indexOf("/**\n * Pure (owner 2026-12-13, \"bangun opsi a\")"));
  assert.ok(prompt.length > 1000 && prompt.includes("Return only the JSON object."), "the council prompt's source");
  assert.doesNotMatch(prompt.replace(/evidence\?\.context\?\.doctrine|evidence\.context\.doctrine/g, ""), /context\.doctrine/);
  assert.doesNotMatch(msgs[0].content.replace(DOCTRINE, ""), /doctrine/i);
});

test("CP-2 the only differences on main's room scenario: undo them (doctrine back in the evidence, no council_prompt) and main 738960c's pin comes back exactly", async () => {
  const r = await quiet(() => roomScenario({ de, ea, oe }, { db: d1, kv }));
  // The engine's call: the system message carries the doctrine; the evidence message does not.
  const seen = r.council_seen[0];
  assert.ok(seen[0].content.includes("ACTIVE SYSTEM DOCTRINE"), "the engine's council carries the doctrine (system)");
  assert.doesNotMatch(seen[1].content, /ACTIVE SYSTEM DOCTRINE/);
  const stored = JSON.parse(r.stored);
  assert.equal(stored.council_prompt.version, de.COUNCIL_PROMPT_ACCOUNTING_VERSION);
  const undoMsgs = (msgs) => {
    if (!Array.isArray(msgs)) return msgs;
    const i = msgs[0].content.indexOf("ACTIVE SYSTEM DOCTRINE");
    const ev = userEvidence(msgs);
    if (i >= 0 && ev.context) ev.context.doctrine = msgs[0].content.slice(i);
    return [msgs[0], { ...msgs[1], content: `EVIDENCE:\n${JSON.stringify(ev)}` }];
  };
  const undoRec = (rec) => { if (!rec || typeof rec !== "object") return rec; const { council_prompt: _p, ...rest } = rec; return rest; };
  const undone = { ...r, record: undoRec(r.record), messages: undoMsgs(r.messages), council_seen: r.council_seen.map(undoMsgs), stored: JSON.stringify(undoRec(stored)) };
  assert.equal(sha(undone), "583816ecb0ec4c7d93eb000ab36298371ac9a242eda173e85b49d776b6fc5bd6", "main 738960c's roomScenario hash (test/room-waive.test.mjs RW-2 before the re-pin)");
  assert.notEqual(sha(r), sha(undone));
});

test("CP-3 decision.council_prompt: chars and estimated tokens per block, the evidence hash, each attempt's metered tokens; price-free; retries use the same trimmed builder", async () => {
  // A council whose first answer is unusable (invalid JSON), so it is asked again on the fallback path, then valid.
  const seen = [];
  const valid = { stance: "WAIT", bias: "NEUTRAL", confidence: 0.6, entry_type: "limit", target: "tp1", summary: "Decision WAIT, bias neutral: nothing lines up.", reasons: ["Nothing lines up."], risks: [], weighed: ["H1"] };
  const env = { AI: { run: async (_m, input) => { seen.push(input.messages); if (seen.length === 1) return { response: "{\"stance\":\"WA", usage: { prompt_tokens: 900, completion_tokens: 50 }, finish_reason: "length" }; return { response: JSON.stringify(valid), usage: { prompt_tokens: 950, completion_tokens: 60 } }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0" };
  const ev = evidenceOf();
  const c = await de.askCouncil(env, ev, { clock: () => Date.parse("2026-12-01T10:00:05Z") });
  assert.ok(c.answer, "answered");
  for (const m of seen) {
    assert.equal(m[0].content, seen[0][0].content, "every attempt: the same system message");
    assert.doesNotMatch(m.map((x) => x.content).slice(1).join("\n"), /ACTIVE SYSTEM DOCTRINE/, "no attempt repeats the doctrine in the evidence");
  }
  const p = c.prompt_accounting;
  assert.equal(p.version, "council-prompt.v1");
  assert.match(p.evidence_hash, /^[0-9a-f]{8}$/);
  assert.equal(p.system.doctrine.chars, DOCTRINE.length);
  assert.equal(p.system.chars, seen[0][0].content.length);
  assert.equal(p.system.static.chars + p.system.doctrine.chars + 2, p.system.chars, "static + \\n\\n + doctrine");
  assert.equal(p.evidence.chars, seen[0][1].content.length);
  assert.deepEqual(Object.keys(p.evidence.blocks), ["bar_close", "witnesses", "quorum", "long", "short", "context"]);
  assert.equal(p.evidence.blocks.context.chars, JSON.stringify({ market: { x: 1 }, previous_decision: null }).length, "the context block without the doctrine");
  assert.equal(seen.length, 2, "asked twice");
  assert.deepEqual(p.attempts.map((a) => [a.kind, a.status, a.usage_tokens]), [["first", "answered", 950], ["fallback", "answered", 1010]]);
  assert.equal(p.est_tokens, p.system.est_tokens + p.evidence.est_tokens);
  assert.doesNotMatch(JSON.stringify(p), PRICE_LIKE);
  // The same evidence gives the same hash; a changed one does not.
  assert.equal(de.councilPromptAccounting(ev, de.councilMessages(ev)).evidence_hash, p.evidence_hash);
  assert.notEqual(de.councilPromptAccounting(evidenceOf({ bar_close: "y" }), de.councilMessages(evidenceOf({ bar_close: "y" }))).evidence_hash, p.evidence_hash);
});

test("CP-4 not an ENGINE_CODE module: the hashes stay", () => {
  assert.equal(Object.keys(ENGINE_CODE).some((k) => /decision-engine/.test(k)), false);
  assert.equal(ENGINE_CODE_HASH, "c4460dcd850eb47a3aec264e7772d2e5f5b8773e9ed906ff3c66d16169582d92");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
});
