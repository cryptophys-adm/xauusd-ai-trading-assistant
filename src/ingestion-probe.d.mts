export const INGEST_PROBE_BUDGET_MS: number;
export const INGEST_PROBE_FIRST_MS: number;
export function probeIngestion(url: string, options: { fetcher: (url: string, init: { signal: AbortSignal }) => Promise<{ json(): Promise<unknown> }>; budgetMs?: number; firstMs?: number; clock?: () => number; timeoutSignal?: (ms: number) => AbortSignal }): Promise<unknown>;
