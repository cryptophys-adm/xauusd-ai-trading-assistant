export declare const SMC_STRUCTURE_VIEW_SCHEMA: string;
export declare const SMC_CHARTS: readonly {
  readonly tf: string;
  readonly label: string;
  readonly interval: string;
  readonly interval_s: number;
}[];
export declare function smcChart(candles: unknown[], chart: { tf: string; label: string; interval: string; interval_s: number }, options?: { now?: number }): Record<string, unknown>;
export declare function readSmcStructureView(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export declare const ICT_KILL_ZONE_TFS: readonly string[];
export declare function ictChart(chart: { tf: string; label: string; interval: string; interval_s: number }, ctx: { candles: Record<string, unknown[]>; now: number }): Record<string, unknown>;
