// The strong-quorum sentence's undo (owner 2026-12-17, "Draft prompt fix"): what a scenario's output was before
// STRONG_QUORUM_PROMPT. The sentence leaves every system message it is in, and each decision.council_prompt gets the
// system message's size back (chars, the static part, and their estimated tokens). test/strong-quorum-prompt.test.mjs
// SQ-5 uses it to prove the sentence is the only difference on the re-pinned scenarios: undone, main's pins come back.
import { STRONG_QUORUM_PROMPT } from "../../src/decision-engine.mjs";

const CUT = `${STRONG_QUORUM_PROMPT} `;
const PROSE_CHARS_PER_TOKEN = 4.5; // src/decision-engine.mjs councilPromptAccounting
const estProse = (n) => Math.round(n / PROSE_CHARS_PER_TOKEN);

function undoAccounting(p) {
  if (!p || typeof p !== "object" || !p.system || typeof p.system.chars !== "number") return p;
  const before = p.system.chars, after = before - CUT.length;
  const out = { ...p, system: { ...p.system, chars: after, est_tokens: estProse(after), static: { ...p.system.static, chars: p.system.static.chars - CUT.length, est_tokens: estProse(p.system.static.chars - CUT.length) } } };
  if (typeof p.est_tokens === "number") out.est_tokens = p.est_tokens - estProse(before) + estProse(after);
  return out;
}

/**
 * Pure: `value` without the sentence. `accounting` true also takes its size out of every council_prompt (use it only on a
 * scenario whose council saw the sentence). Strings that hold a JSON record are parsed, undone and serialized again.
 */
export function undoStrongQuorum(value, { accounting = true } = {}) {
  const walk = (v) => {
    if (typeof v === "string") {
      if (v.includes(CUT)) return v.split(CUT).join("");
      if (accounting && v.startsWith("{") && v.includes("\"council_prompt\"")) {
        try { return JSON.stringify(walk(JSON.parse(v))); } catch { return v; }
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = k === "council_prompt" && accounting ? undoAccounting(walk(x)) : walk(x);
      return out;
    }
    return v;
  };
  return walk(value);
}
