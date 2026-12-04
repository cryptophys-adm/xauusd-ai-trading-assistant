// Types for src/harmonic-nav-step.mjs (PR-H2: the harmonic navigator's two arms, scored by the 5-minute ledger step).
export const HARMONIC_NAV_OUTCOME_RULE: string;
export function harmonicNavOutcome(row: unknown, bars: unknown[], opts?: { now?: number }): { rule: string; live: unknown; shadow: unknown };
export function outcomeOpenSql(path: string): string;
export function harmonicNavOutcomeFinal(outcome: unknown): boolean;
export function harmonicNavOutcomeStep(env: unknown, opts?: { now?: number; bars?: unknown[] | null }): Promise<{ status: string; decisions?: { decision_key: string; live: string | null; shadow: string | null }[]; error?: string }>;
