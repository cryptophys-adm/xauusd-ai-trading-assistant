export declare const AMD_SCHEMA: string;
export declare const AMD_MODES: readonly string[];
export declare const AMD_STATES: readonly string[];
export declare const AMD_DEFAULTS: Readonly<Record<string, number>>;
export declare function amdMode(env: Record<string, unknown> | undefined | null): "on" | "record" | "off";
export declare function analyzeAmd(bars?: Array<Record<string, unknown>>, options?: {
  atr15?: number | null;
  atr1h?: number | null;
  htfBias?: string;
  corroboration?: Record<string, unknown>;
  params?: Record<string, number>;
}): Record<string, any>;
export declare function amdReading(analysis: Record<string, any> | null | undefined): Record<string, any>;
