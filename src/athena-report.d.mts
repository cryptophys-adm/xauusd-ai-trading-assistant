export const ATHENA_GATE: Readonly<Record<string, unknown>>;
export const ATHENA_EXITS: readonly string[];
export function readAthenaReading(env: unknown, options?: { limit?: number }): Promise<Record<string, unknown>>;
export function readAthenaLedger(env: unknown, options?: { variant?: number; arm?: string | null; limit?: number; now?: number }): Promise<Record<string, unknown>>;
export function readAthenaCompare(env: unknown, options?: { weeks?: number; now?: number }): Promise<Record<string, unknown>>;
export const ATHENA_LIVE_VERSION: Readonly<{ variant: 1; tag: string; commit: string }>;
export const ATHENA_EXPERIMENTAL: readonly Readonly<{ arm: string; key: string }>[];
