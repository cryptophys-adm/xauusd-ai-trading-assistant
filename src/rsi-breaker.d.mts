export const RSI_BREAKER_VERSION: string;
export const RSI_BREAKER_KEY: string;
export const RSI_BREAKER_MODES: readonly string[];
export const RSI_BREAKER_RULES: Readonly<{ trades: number; net_r_floor: number; dd_pct: number; events_kept: number; live_hours: number }>;
export function rsiBreakerMode(env: unknown): "off" | "record";
export function breakerOf(input: { rs?: number[]; accounts?: Array<{ peak: number; balance: number }>; rules?: unknown }): Record<string, any>;
export function nextBreakerState(prev: unknown, cond: Record<string, any>, options?: { now?: number; rules?: unknown }): Record<string, any>;
export function runRsiBreakerStep(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export function readRsiBreaker(env: unknown): Promise<Record<string, any> | null>;
