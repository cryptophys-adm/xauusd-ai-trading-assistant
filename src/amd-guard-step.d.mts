// Types for src/amd-guard-step.mjs (PR-RFC2a: the RFC1-comparable outcome of each AMD counterfactual block).
export const AMD_OUTCOME_RULE: Readonly<{ id: string; lots: number; cost_model: string; fill_window_ms: number; bars: string }>;
export const AMD_OUTCOME_FINAL: readonly string[];
export const AMD_OUTCOME_LOOKBACK_MS: number;
export type AmdOutcome = { rule: string; status: "pending" | "open" | "closed" | "cancelled"; net_r: number | null; gross_r: number | null };
export function cellCOutcome(decision: unknown, bars: unknown[], opts?: { now?: number }): AmdOutcome | null;
export function amdOutcomeStep(env: unknown, opts?: { now?: number; bars?: unknown[] | null }): Promise<{ status: string; decisions?: { decision_key: string; status: string }[]; error?: string }>;
