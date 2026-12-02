export declare const AMD_SCHEMA: string;
export declare const AMD_MODES: readonly string[];
export declare const AMD_STATES: readonly string[];
export declare const AMD_DEFAULTS: Readonly<Record<string, number>>;
export declare function amdMode(env: Record<string, unknown> | undefined | null): "on" | "record" | "off";
export declare function analyzeAmd(bars?: Array<Record<string, unknown>>, options?: {
  atr15?: number | null;
  atr1h?: number | null;
  htfBias?: string;
  /** Signed: +1 bullish, -1 bearish, 0 none; counted only in the box's own direction. */
  corroboration?: { lens_b_sweep?: number; gmi_absorption?: number } | null;
  params?: Record<string, number>;
}): Record<string, any>;
export declare function amdReading(analysis: Record<string, any> | null | undefined): Record<string, any>;
