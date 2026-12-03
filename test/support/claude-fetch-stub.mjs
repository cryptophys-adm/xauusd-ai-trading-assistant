// CL1 PR3: a stand-in for the Messages API behind globalThis.fetch (the SDK client the shadow builds reads it), so the
// rooms' wiring is tested end to end without a network or a production test seam. Each request is recorded; `answer(body)`
// returns the JSON the model would give (an object), or a { status, body } error. Restore with the returned `restore()`.
const URL_RE = /api\.anthropic\.com\/v1\/messages/;

export function stubClaudeFetch(answer) {
  const prev = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    if (!URL_RE.test(String(url?.url ?? url))) return prev(url, init);
    const body = JSON.parse(init.body);
    const entry = { body, at: seen.length };
    seen.push(entry);
    const out = await answer(body, entry);
    if (out && out.__error) return new Response(JSON.stringify({ type: "error", error: { type: out.type ?? "api_error", message: "stub" } }), { status: out.status ?? 500, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({
      id: "msg_stub", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: JSON.stringify(out) }],
      usage: { input_tokens: 800, output_tokens: 90, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { seen, restore: () => { globalThis.fetch = prev; } };
}

/** The text of a recorded request (system and turns). */
export const requestText = (body) => [...(body.system ?? []).map((b) => b.text), ...(body.messages ?? []).map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))].join("\n");

/** A fake key built at runtime (never a realistic key format). */
export const FAKE_CLAUDE_KEY = ["test", "only", "not", "a", "key"].join("-");
