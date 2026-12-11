// The Decision Engine's Telegram text at message time (orchestrator 2026-12-03, owner "Ya"): the Cerebrum heartbeat of
// the 13:30Z bar read "still WAIT … The long setup is ready at … The council did not answer (skipped_both_sides_blocked),
// so" while both sides were blocked by amd_manipulation_active (the long otherwise clean), and clip(summary, 300) cut it
// mid-sentence. Text only: nothing here is stored, reaches a model prompt or a decision input, or changes a stance, a
// guard, a council call or a switch. The stored summary (fallbackText, the council's) is never rewritten; the message
// shows it with the blocked strategy headline labelled and a reason code in words.
import { AMD_GUARD_CHECK } from "./amd-guard.mjs";
import { PRICE_LIKE } from "./public-projection.mjs";

const isStr = (s) => typeof s === "string" && s.trim() !== "";

/** The guardrail checks in words (guardrailsFor's ids; any other id shows with its underscores as spaces). */
export const CHECK_WORDS = Object.freeze({
  market_open: "market closed",
  fresh: "15m or 1H room not current",
  quorum: "quorum short",
  no_veto: "veto",
  levels: "no key-level plan",
  reward: "reward short",
  zone_ahead: "opposing zone ahead",
  smc_zone_ahead: "opposing SMC order block ahead",
  room: "no room between key zones",
  room_liquidity: "liquidity squeeze",
  [AMD_GUARD_CHECK]: "AMD manipulation active",
  // PRE_COUNCIL_GATES_MODE "on" (src/pre-council-gates.mjs PRE_GATE_CHECKS): the EA's own gates, joined to the guardrails.
  pre_kill: "EA killed",
  pre_pause: "EA paused",
  pre_blackout: "event blackout",
  pre_arm: "no armed strategy",
  pre_range_mode: "range mode",
  pre_cell_gate: "range cell gate",
  // AL_INTEGRATION guard "on" (src/al-guard.mjs AL_GUARD_CHECKS): Algo Labs' veto side and hard blocks.
  al_veto_side: "Algo Labs veto",
  al_hard_block: "Algo Labs hard block",
  // AL_INTEGRATION filter "on" (src/al-filter.mjs AL_FILTER_CHECK): the owner's all-agree checklist is not all-pass.
  al_filter: "Algo Labs filter",
  // DPG-2 DECIDE_PRICE_GATE_MODE "on" (src/decide-price-gate.mjs): the limit already past price when the decision was made.
  decide_price: "price already past the entry at decide time"
});
export const checkWords = (id) => CHECK_WORDS[id] ?? String(id ?? "check").replace(/_/g, " ");

/** The council's skip and the fallback's reason codes in words (other reasons are already words). */
export const REASON_WORDS = Object.freeze({
  skipped_both_sides_blocked: "not asked: both sides were blocked"
});
const CODE = /^[a-z]+(?:_[a-z]+)+$/;
export const reasonWords = (code) => (REASON_WORDS[code] ?? (CODE.test(String(code ?? "")) ? String(code).replace(/_/g, " ") : String(code ?? "")));

/** Dotted abbreviations whose period never ends a sentence (single letters: "U.S.", "e.g.", "i.e.", "a.m."). */
const ABBREVIATIONS = new Set(["vs.", "approx.", "cf.", "incl.", "mr.", "mrs.", "ms.", "dr.", "st.", "no.", "fig."]);
const isAbbreviation = (upToPeriod) => {
  const word = (/\S+$/.exec(upToPeriod)?.[0] ?? "").replace(/^["'\u201C\u2018(\[]+/, "");
  return /^(?:[A-Za-z]\.){2,}$/.test(word) || ABBREVIATIONS.has(word.toLowerCase());
};

/** The bracket depth at index `i` of `t` (round and square brackets). */
const depthAt = (t, i) => { let d = 0; for (let j = 0; j < i; j++) { if (t[j] === "(" || t[j] === "[") d++; else if ((t[j] === ")" || t[j] === "]") && d > 0) d--; } return d; };

/** A check detail's limit in the message (the zone_ahead detail runs to about 170 characters: it is said whole). */
export const CHECK_DETAIL_MAX = 220;

/**
 * Pure: `s` at most `n` characters, never cut inside a sentence: the text up to the last sentence end that fits (however
 * early), else (one sentence longer than `n`) up to the last word that fits followed by "…". With `clause`, that one
 * sentence ends at its last clause boundary that fits (a comma, semicolon or dash before a space) when there is one, so a
 * clause is never left half said. Unchanged when it fits.
 */
export function clipText(s, n, { clause = false } = {}) {
  const t = String(s ?? "");
  if (t.length <= n) return t;
  const head = t.slice(0, n);
  // A sentence end may carry closing quotes or brackets before the space ('… "done." Next …'); an abbreviation's period
  // ("U.S.", "e.g.", "vs.") is not one.
  const ends = [...head.matchAll(/[.!?]["'\u201D\u2019)\]]*(?=\s|$)/g)]
    .filter((m) => !(head[m.index] === "." && isAbbreviation(head.slice(0, m.index + 1))))
    .map((m) => m.index + m[0].length);
  const end = ends.at(-1);
  if (end) return t.slice(0, end);
  const room = head.slice(0, Math.max(0, n - 1));
  if (clause) {
    // The last clause boundary that fits ("…, short of the 1R it needs, and the trend …" ends after "needs"); a comma
    // inside a bracket is not one.
    const bounds = [...room.matchAll(/\s*[,;]\s|\s[–—-]\s/g)].filter((m) => depthAt(room, m.index) === 0).map((m) => m.index);
    const at = bounds.at(-1);
    if (at) return `${room.slice(0, at)}…`;
  }
  const cut = room.replace(/\s+\S*$/, "").replace(/[\s,;:–-]+$/, "");
  return `${cut || room}…`;
}

/**
 * Pure: one failing check as a short phrase, its detail after the words (the AMD guard's in its own words). A detail with
 * a price-like number (the room check names the key zones' prices) is left out, the words alone: the text goes to Telegram
 * and the Cerebrum heartbeat, which carry no price levels (AGENTS.md).
 */
export function checkPhrase(c) {
  const words = checkWords(c?.id);
  const raw = isStr(c?.detail) ? c.detail.trim() : "";
  const detail = PRICE_LIKE.test(raw) ? "" : raw;
  if (c?.id === AMD_GUARD_CHECK) {
    const m = /\(([^)]*)\)\s*:?\s*(.*)$/.exec(detail);
    return m ? `${words} (${m[1]})${m[2] ? `; ${m[2].replace(/\.$/, "")}` : ""}` : words;
  }
  return detail ? `${words} (${clipText(detail, CHECK_DETAIL_MAX, { clause: true }).replace(/\.$/, "")})` : words;
}

const SIDES = [["long", "Long"], ["short", "Short"]];
const failing = (g) => (Array.isArray(g?.checks) ? g.checks.filter((c) => c && c.pass === false) : []);

/**
 * Pure: the lines that say why a WAIT's sides are blocked, from d.guardrails, first in the message. Both sides blocked
 * by the same check for the same reason (same detail): one "Both sides blocked" line; a side's other failing checks after it; a side blocked by that one
 * check alone: "every other check passes". Empty for a BUY or SELL, or a record without guardrails.
 */
export function blockedLines(d) {
  if (d?.stance !== "WAIT" || !d?.guardrails) return [];
  const blocked = SIDES.filter(([k]) => d.guardrails[k] && d.guardrails[k].allowed === false).map(([k, word]) => ({ k, word, fails: failing(d.guardrails[k]) }));
  if (!blocked.length) return [];
  const lines = [];
  const both = blocked.length === 2;
  // Shared only when the reason is the same on both sides (the same check and the same detail): guardrailsFor words
  // most checks per side (a quorum short on both sides reads bullish on one, bearish on the other).
  const same = (a, b) => a.id === b.id && String(a.detail ?? "").trim() === String(b.detail ?? "").trim();
  const commonIds = both ? blocked[0].fails.filter((c) => blocked[1].fails.some((o) => same(c, o))).map((c) => c.id) : [];
  if (commonIds.length) lines.push(`Both sides blocked: ${commonIds.map((id) => checkPhrase(blocked[0].fails.find((c) => c.id === id))).join("; ")}.`);
  for (const s of blocked) {
    const own = s.fails.filter((c) => !commonIds.includes(c.id));
    if (own.length) lines.push(`${s.word} ${commonIds.length ? "also" : "blocked"}: ${own.map(checkPhrase).join("; ")}.`);
    else if (s.fails.length === 1) lines.push(`${s.word}: every other check passes.`);
  }
  // The council's skip in words (it is asked only while a side is open), unless the summary already says it.
  const reason = d.council_note ?? null;
  if (reason && REASON_WORDS[reason] && !String(d.summary ?? "").includes(`(${reason})`)) lines.push(`The council was ${REASON_WORDS[reason]}.`);
  return lines;
}

/**
 * Pure: the stored summary as the message shows it: a reason code in words, and the strategy headline of a blocked side
 * not presented as ready (the fallback writes the strategy's headline as its "why"). The stored summary is unchanged.
 */
export function summaryText(d) {
  let s = String(d?.summary ?? "");
  // "The council did not answer (skipped_both_sides_blocked)" -> "The council was not asked: both sides were blocked"
  s = s.replace(/The council did not answer \(([a-z_]+)\)/g, (all, code) => (REASON_WORDS[code] ? `The council was ${REASON_WORDS[code]}` : CODE.test(code) ? `The council did not answer (${reasonWords(code)})` : all));
  const headline = isStr(d?.strategy?.headline) ? d.strategy.headline.trim().replace(/\.$/, "") : null;
  const dir = String(d?.strategy?.direction ?? "").toUpperCase();
  const side = dir === "LONG" ? "long" : dir === "SHORT" ? "short" : null;
  if (headline && side && d?.guardrails?.[side]?.allowed === false && s.includes(headline)) {
    s = s.replace(headline, `the strategy's ${side} setup (blocked, see above)`);
  }
  return s;
}
