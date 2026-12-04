// The Decision Engine's Telegram text at message time (src/decision-text.mjs): the 13:30Z heartbeat of 2026-12-03 rebuilt
// as a price-free fixture (both sides blocked by AMD, the long otherwise clean, the council skipped), and the clip that
// never cuts inside a sentence. Text only: the stored summary is not rewritten.
import test from "node:test";
import assert from "node:assert/strict";
import { decisionMessage, heartbeatMessage, heartbeatReport, COUNCIL_SKIP_REASON } from "../src/decision-engine.mjs";
import { blockedLines, summaryText, clipText, checkPhrase, reasonWords, CHECK_WORDS, CHECK_DETAIL_MAX } from "../src/decision-text.mjs";
import { PRE_GATE_CHECKS } from "../src/pre-council-gates.mjs";
import { amdGuardCheck } from "../src/amd-guard.mjs";
import { PRICE_LIKE } from "../src/public-projection.mjs";

const AMD = amdGuardCheck({ state: "MANIPULATION", direction: -1, manipulation: { reclaimed: false } });
const pass = (id, detail = "ok") => ({ id, pass: true, detail });
const HEADLINE = "The long setup is ready at the key zone, waiting for a verified 5m (or 15m) Prophet buy confirmation.";
// The fallback's own text (decision-engine.mjs fallbackText) for this bar, as stored.
const SUMMARY = `Decision WAIT, bias neutral: ${HEADLINE.replace(/\.$/, "")}. The council did not answer (${COUNCIL_SKIP_REASON}), so the deterministic fallback decided.`;
const bar1330 = () => ({
  decision_key: "OANDA:XAUUSD:15:fixture", bar_close: "2026-12-03T13:30:00.000Z", stance: "WAIT", bias: "NEUTRAL", confidence: 0, source: "fallback",
  council_note: COUNCIL_SKIP_REASON, fallback_reason: COUNCIL_SKIP_REASON, summary: SUMMARY,
  strategy: { direction: "LONG", headline: HEADLINE },
  guardrails: {
    long: { allowed: false, checks: [pass("market_open"), pass("fresh"), pass("quorum"), pass("no_veto"), pass("levels"), pass("reward"), pass("room"), AMD] },
    short: { allowed: false, checks: [pass("market_open"), pass("fresh"), { id: "quorum", pass: false, detail: "31% of the witnesses' weight leans bearish (more than 45% needed)" }, pass("no_veto"), pass("levels"), pass("reward"), pass("room"), AMD] }
  },
  trade: null, overruled: null
});

test("DT-1: the 13:30Z heartbeat says why both sides are blocked first, in words, and never calls the blocked long ready", () => {
  const d = bar1330();
  const msg = heartbeatMessage(d, "2026-12-03T12:45:00.000Z");
  const lines = msg.split("\n");
  assert.equal(lines[2], "Both sides blocked: AMD manipulation active (a buy-side sweep above the accumulation, not reclaimed); no new entry until it reclaims or resolves.");
  assert.equal(lines[3], "Long: every other check passes.");
  assert.equal(lines[4], "Short also: quorum short (31% of the witnesses' weight leans bearish (more than 45% needed)).");
  assert.match(lines[5], /^Decision WAIT, bias neutral: the strategy's long setup \(blocked, see above\)\. The council was not asked: both sides were blocked, so the deterministic fallback decided\.$/);
  assert.doesNotMatch(msg, /ready/);
  assert.doesNotMatch(msg, /skipped_both_sides_blocked/);
  assert.doesNotMatch(msg, /\d{3,}\.\d/, "price-free fixture, no price in the text");
  // The decision message (a stance change) carries the same lines before its summary.
  const dm = decisionMessage(d);
  assert.ok(dm.indexOf("Both sides blocked:") < dm.indexOf("Decision WAIT"));
  assert.doesNotMatch(dm, /ready|skipped_both_sides_blocked/);
});

test("DT-2: the stored record is not rewritten; the summary's words come at message time only", () => {
  const d = bar1330();
  const before = JSON.stringify(d);
  heartbeatMessage(d, null); decisionMessage(d); heartbeatReport(d, null); blockedLines(d); summaryText(d);
  assert.equal(JSON.stringify(d), before);
  assert.equal(d.summary, SUMMARY);
});

test("DT-3: a side clean but for one check says so; a council skip absent from the summary gets its own line", () => {
  const d = { ...bar1330(), summary: "Decision WAIT, bias neutral: no witness set gives a trade." };
  const lines = blockedLines(d);
  assert.deepEqual(lines.slice(-2), ["Short also: quorum short (31% of the witnesses' weight leans bearish (more than 45% needed)).", "The council was not asked: both sides were blocked."]);
  // Different checks on each side: per side, no "both" line.
  const e = bar1330();
  e.guardrails.long.checks = e.guardrails.long.checks.map((c) => (c.id === AMD.id ? pass(AMD.id) : c.id === "room" ? { id: "room", pass: false, detail: "price is squeezed between two key zones" } : c));
  e.guardrails.short.checks = e.guardrails.short.checks.map((c) => (c.id === AMD.id ? pass(AMD.id) : c));
  assert.deepEqual(blockedLines(e).slice(0, 2), ["Long blocked: no room between key zones (price is squeezed between two key zones).", "Short blocked: quorum short (31% of the witnesses' weight leans bearish (more than 45% needed))."]);
});

test("DT-3b: a check failing on both sides for different reasons (each side's own detail) is not shared", () => {
  const d = bar1330();
  const q = (detail) => ({ id: "quorum", pass: false, detail });
  d.guardrails.long.checks = [pass("market_open"), q("40% of the witnesses' weight leans bullish (more than 45% needed)"), pass("room")];
  d.guardrails.short.checks = [pass("market_open"), q("31% of the witnesses' weight leans bearish (more than 45% needed)"), pass("room")];
  const lines = blockedLines(d);
  assert.ok(!lines.some((l) => l.startsWith("Both sides blocked")));
  assert.deepEqual(lines.slice(0, 2), ["Long blocked: quorum short (40% of the witnesses' weight leans bullish (more than 45% needed)).", "Short blocked: quorum short (31% of the witnesses' weight leans bearish (more than 45% needed))."]);
  // The same quorum detail on both sides, beside AMD's: both shared.
  d.guardrails.long.checks = [q("no quorum on either side"), AMD];
  d.guardrails.short.checks = [q("no quorum on either side"), AMD];
  assert.equal(blockedLines(d)[0], "Both sides blocked: quorum short (no quorum on either side); AMD manipulation active (a buy-side sweep above the accumulation, not reclaimed); no new entry until it reclaims or resolves.");
});

test("DT-3c: a check detail with a price-like number (the room check's key zones) shows as words only", () => {
  // Synthetic zone numbers, the shape guardrailsFor's squeezed room detail has.
  const squeezed = "price is squeezed: the key zones below (1000.00–1001.50) and above (1009.00) are 7.50 apart, less than one 1H average range (9.00)";
  assert.equal(checkPhrase({ id: "room", pass: false, detail: squeezed }), "no room between key zones");
  const e = bar1330();
  e.guardrails.long.checks = e.guardrails.long.checks.map((c) => (c.id === "room" ? { id: "room", pass: false, detail: squeezed } : c));
  e.guardrails.short.checks = e.guardrails.short.checks.map((c) => (c.id === "room" ? { id: "room", pass: false, detail: squeezed } : c));
  const lines = blockedLines(e);
  assert.match(lines[0], /^Both sides blocked: no room between key zones; AMD manipulation active/);
  for (const text of [heartbeatMessage(e, null), heartbeatReport(e, null).body.text, decisionMessage(e)]) assert.doesNotMatch(text, PRICE_LIKE);
  // A price-free detail still shows.
  assert.equal(checkPhrase({ id: "room", pass: false, detail: "price is squeezed between two key zones" }), "no room between key zones (price is squeezed between two key zones)");
});

test("DT-3d: the pre-council gates' checks (PRE_COUNCIL_GATES_MODE on) read in words, never as a code", () => {
  for (const id of Object.values(PRE_GATE_CHECKS)) assert.ok(CHECK_WORDS[id], `${id} has words`);
  // A blackout on both sides (side-independent) and a range-mode hold on the short only, as preCouncilGates words them.
  const e = bar1330();
  const blackout = { id: PRE_GATE_CHECKS.blackout, pass: false, detail: "the event blackout is in force (US CPI): the EA enters nothing" };
  const range = { id: PRE_GATE_CHECKS.range_mode, pass: false, detail: "range mode: no range strategy (range_fade or range_scalp) has a plan on the short side" };
  e.guardrails.long.checks = [...e.guardrails.long.checks.filter((c) => c.id !== AMD.id), blackout];
  e.guardrails.short.checks = [...e.guardrails.short.checks.filter((c) => c.id !== AMD.id), blackout, range];
  const lines = blockedLines(e);
  assert.equal(lines[0], "Both sides blocked: event blackout (the event blackout is in force (US CPI): the EA enters nothing).");
  assert.equal(lines[1], "Long: every other check passes.");
  assert.equal(lines[2], "Short also: quorum short (31% of the witnesses' weight leans bearish (more than 45% needed)); range mode (range mode: no range strategy (range_fade or range_scalp) has a plan on the short side).");
  assert.doesNotMatch(lines.join("\n"), /pre_|pre (kill|pause|blackout|arm|range|cell)/);
  assert.equal(checkPhrase({ id: PRE_GATE_CHECKS.kill, pass: false }), "EA killed");
});

test("DT-4: BUY, SELL and records without guardrails get no blocked lines; their text is as before", () => {
  assert.deepEqual(blockedLines({ ...bar1330(), stance: "BUY" }), []);
  assert.deepEqual(blockedLines({ stance: "WAIT" }), []);
  const plain = { stance: "WAIT", bias: "BEARISH", confidence: 0, source: "council", bar_close: "2026-11-17T07:00:00.000Z", summary: "Decision WAIT, bias bearish: waiting for the trigger." };
  assert.equal(summaryText(plain), plain.summary);
  assert.match(decisionMessage(plain), /\nDecision WAIT, bias bearish: waiting for the trigger\.\n/);
  // A headline whose side is open is left as it is.
  const open = bar1330(); open.guardrails.long.allowed = true;
  assert.match(summaryText(open), /The long setup is ready at the key zone/);
});

test("DT-5: clipText never cuts inside a sentence or a word, and stays inside the limit", () => {
  const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i + 1} explains one more reason for the stance.`).join(" ");
  for (const n of [300, 700, 1800]) {
    const c = clipText(long, n);
    assert.ok(c.length <= n, `${c.length} <= ${n}`);
    assert.match(c, /[.!?]$/);
    assert.ok(long.startsWith(c));
  }
  // One long sentence: a word boundary and an ellipsis.
  const one = `Decision WAIT, bias neutral: ${"the witnesses disagree and ".repeat(30)}nothing trades.`;
  const c = clipText(one, 300);
  assert.ok(c.length <= 300 && c.endsWith("…"));
  assert.ok(one.startsWith(c.slice(0, -1)));
  assert.match(c.slice(0, -1), /[a-z]$/, "ends on a whole word");
  assert.equal(clipText("short.", 300), "short.");
  // A short first sentence, then one that crosses the limit: the complete sentence, never a cut second one.
  const early = `WAIT. ${"This is a sentence that keeps going ".repeat(20)}to the end.`;
  assert.equal(clipText(early, 300), "WAIT.");
  // A sentence ending in a closing quote or bracket is a complete sentence.
  const quoted = `The council said "done." ${"Then another sentence keeps going ".repeat(20)}to the end.`;
  assert.equal(clipText(quoted, 300), 'The council said "done."');
  assert.equal(clipText(`It waits (for the close.) ${"more words ".repeat(60)}end.`, 300), "It waits (for the close.)");
  assert.equal(clipText(`Kept \u201Cdone.\u201D ${"more words ".repeat(60)}end.`, 300), "Kept \u201Cdone.\u201D");
  // An abbreviation's period is not a sentence end: the word fallback, never a fragment through "U.S." or "e.g.".
  for (const abbr of ["U.S.", "e.g.", "i.e.", "vs."]) {
    const t = `WAIT while the ${abbr} data ${"keeps the witnesses apart and ".repeat(20)}nothing trades.`;
    const c = clipText(t, 300);
    assert.ok(c.endsWith("…") && c.length <= 300, `${abbr}: ${c.slice(-30)}`);
    assert.ok(c.length > 100, `${abbr}: not cut at the abbreviation`);
  }
  // A real sentence end after an abbreviation is still kept.
  assert.equal(clipText(`The U.S. data is out. ${"Another sentence that keeps going ".repeat(20)}to the end.`, 300), "The U.S. data is out.");
  // The heartbeat with a long summary: no line ends mid-sentence, the report stays inside 1800.
  const d = { ...bar1330(), summary: long };
  const hb = heartbeatMessage(d, null).split("\n");
  const sumLine = hb.find((l) => l.startsWith("Sentence number 1 "));
  assert.ok(sumLine.length <= 300 && sumLine.endsWith("."));
  const rep = heartbeatReport({ ...d, summary: long.repeat(10) }, null);
  assert.ok(rep.body.text.length <= 1800);
});

test("DT-6: words for the codes and the AMD check", () => {
  assert.equal(reasonWords(COUNCIL_SKIP_REASON), "not asked: both sides were blocked");
  assert.equal(reasonWords("model failed: timeout"), "model failed: timeout");
  assert.equal(checkPhrase(AMD), "AMD manipulation active (a buy-side sweep above the accumulation, not reclaimed); no new entry until it reclaims or resolves");
  assert.equal(checkPhrase({ id: "some_new_check", pass: false }), "some new check");
});

test("DT-7: the live zone_ahead details of 2026-12-03 (16:30Z-17:15Z) read whole, numbers with a unit kept; an over-long detail ends at a clause", () => {
  // The guardrails' own words, as stored (zoneAheadCheck): no price, distances in ATR and R, the trend's lean.
  const LONG = "the nearest medium worn supply zone lies 0.56 ATR ahead of the long entry (0.58R), short of the 1R it needs, and the trend (lean +0.01) is not with the trade";
  const SHORT_IN = "the short entry sits inside a strong worn demand zone (no room), short of the 1R it needs, and the trend (lean +0.01) is not with the trade";
  const SHORT_AHEAD = "the nearest strong worn demand zone lies 0.05 ATR ahead of the short entry (0.06R), short of the 1R it needs, and the trend (lean +0.01) is not with the trade";
  for (const detail of [LONG, SHORT_IN, SHORT_AHEAD]) {
    assert.doesNotMatch(detail, PRICE_LIKE, "no price-like number");
    assert.ok(detail.length <= CHECK_DETAIL_MAX, `${detail.length} fits`);
    assert.equal(checkPhrase({ id: "zone_ahead", pass: false, detail }), `opposing zone ahead (${detail})`);
  }
  const d = { ...bar1330(), council_note: COUNCIL_SKIP_REASON, summary: "Decision WAIT, bias neutral.", strategy: null, guardrails: {
    long: { allowed: false, checks: [pass("market_open"), { id: "quorum", pass: false, detail: "27% of the witnesses' weight leans bullish (more than 50% needed)" }, { id: "zone_ahead", pass: false, detail: LONG }] },
    short: { allowed: false, checks: [pass("market_open"), pass("quorum"), { id: "zone_ahead", pass: false, detail: SHORT_IN }] } } };
  assert.deepEqual(blockedLines(d), [
    `Long blocked: quorum short (27% of the witnesses' weight leans bullish (more than 50% needed)); opposing zone ahead (${LONG}).`,
    `Short blocked: opposing zone ahead (${SHORT_IN}).`,
    "The council was not asked: both sides were blocked."
  ]);
  for (const line of heartbeatMessage(d, null).split("\n")) assert.doesNotMatch(line, /\w…/, "no clause cut mid-word");
  // Longer than the limit: it ends after the last whole clause that fits, never inside a bracket or mid-clause.
  const over = `${LONG}, while the 1H range is narrow, the session is thin and the witnesses are split across the zone's edge`;
  const p = checkPhrase({ id: "zone_ahead", pass: false, detail: over });
  const inner = p.slice("opposing zone ahead (".length, -1);
  assert.ok(inner.length <= CHECK_DETAIL_MAX, `${inner.length}`);
  assert.equal(inner, `${LONG}, while the 1H range is narrow…`);
  // A clause boundary inside a bracket is not used; without any boundary the word fallback stays.
  assert.equal(clipText("aaa (bb, cc dd ee ff gg hh) ii jj", 20, { clause: true }), "aaa (bb, cc dd ee…");
  assert.equal(clipText("one two, three four five six seven", 20, { clause: true }), "one two…");
  assert.equal(clipText("one two three four five six seven", 20, { clause: true }), "one two three four…");
});
