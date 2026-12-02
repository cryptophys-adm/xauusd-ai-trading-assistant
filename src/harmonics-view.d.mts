export declare const HARMONICS_VIEW_SCHEMA: string;
export declare const HARMONIC_VIEW_BARS: number;
export declare const HARMONICS_CHARTS: readonly {
  readonly tf: string;
  readonly label: string;
  readonly interval: string;
  readonly interval_s: number;
}[];
export declare function harmonicPatternsMode(env: unknown): "off" | "record" | "on";
export declare function readHarmonicsView(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
