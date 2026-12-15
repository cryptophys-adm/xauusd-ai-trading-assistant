export const MODEL_BASELINE_VERSION: string;
export function modelBaselineRegularizedMode(env: unknown): "on" | "off";
export function runModelBaseline(env: unknown, options?: { now?: number; loadRows?: () => Promise<unknown[]>; loadLiveNotes?: () => Promise<unknown[]>; loadGbm?: () => Promise<unknown> }): Promise<Record<string, any> & { status: string }>;
export function readBaseline(env: unknown): Promise<Record<string, any> | null>;
export function baselineStatus(baseline: unknown): Record<string, any> | null;
export function prospectiveRecord(rows: unknown[]): Record<string, any>;
export function pruneCollinearFeatures(rows: unknown[], scale: Record<string, [number, number]>, options?: { maxCorr?: number }): Record<string, [number, number]>;
export function fitRegularizedLogistic(rows: unknown[], options?: Record<string, any>): Record<string, any>;
export function trainRegularizedBaseline(rows: unknown[], options?: Record<string, any>): Record<string, any>;
