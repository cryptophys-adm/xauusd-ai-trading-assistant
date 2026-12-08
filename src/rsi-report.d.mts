export const RSI_REPORT_VERSION: string;
export const RSI_REPORT_KEY: string;
export const RSI_REPORT_TTL_S: number;
export const RSI_CLOSE_BATCH: number;
export function weekStartMs(now: number): number;
export function closeDueImprovements(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export function rsiReportOf(input: { weekStart: string; weekEnd: string; applied?: unknown[]; closed?: unknown[]; generatedAt: string; meta?: unknown; breaker?: unknown }): Record<string, any>;
export function runRsiReportStep(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export function readRsiReport(env: unknown): Promise<Record<string, unknown>>;
