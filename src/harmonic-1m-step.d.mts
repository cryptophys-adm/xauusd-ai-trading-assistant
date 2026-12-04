// Types for src/harmonic-1m-step.mjs (PR-H5: the 1m harmonic PRZ's two arms, scored by the 5-minute ledger step).
export const HARMONIC_1M_OUTCOME_RULE: string;
export function harmonic1mOutcome(row: unknown, bars: unknown[], opts?: { now?: number }): { rule: string; live: unknown; shadow: unknown };
export function harmonic1mOutcomeFinal(outcome: unknown): boolean;
export function harmonic1mOutcomeStep(env: unknown, opts?: { now?: number; bars?: unknown[] | null }): Promise<{ status: string; decisions?: { decision_key: string; live: string | null; shadow: string | null }[]; error?: string }>;
