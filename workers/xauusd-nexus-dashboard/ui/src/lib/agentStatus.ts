// AG1 (src/agent-policy.mjs): a strategy agent's status reads live, suspended or off; "shadow" is gone (owner
// 2026-12-06: "tidak ada lagi agent shadow"). A decision stored before AG1 still carries "shadow": it reads "suspended".

/** The status word for a strategy agent: "shadow" (a record from before AG1) reads "suspended". */
export function agentStatusText(status: unknown): string {
  const s = typeof status === "string" ? status : "";
  return s === "shadow" ? "suspended" : s || "suspended";
}

/** The status label with who holds it: the owner's pin, the breaker, or the Aether policy. */
export function agentStatusLabel(a: { status?: unknown; suspended?: unknown; policy?: { pinned?: boolean } | null } | null | undefined): string {
  const s = agentStatusText(a?.status);
  if (s !== "suspended") return s;
  if (a?.suspended) return "suspended (breaker)";
  return a?.policy && a.policy.pinned === false ? "suspended (Aether)" : "suspended";
}

/** The policy's last move in words, price-free: "suspended → live on 2026-12-14 (return)". */
export function lastMoveText(m: { from?: string; to?: string; at?: string; kind?: string } | null | undefined): string | null {
  if (!m || !m.from || !m.to) return null;
  return `${agentStatusText(m.from)} → ${agentStatusText(m.to)}${m.at ? ` on ${String(m.at).slice(0, 10)}` : ""}${m.kind ? ` (${m.kind.replace("_", " ")})` : ""}`;
}
