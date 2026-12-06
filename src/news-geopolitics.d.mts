export const NEWS_GEOPOLITICS_MODES: readonly ["off", "record", "on"];
export const GEOPOLITICS: "GEOPOLITICS";
export function newsGeopoliticsModeOf(env: unknown): "off" | "record" | "on";
export function isGeopolitical(a: unknown): boolean;
export function isGeopoliticsOnly(a: unknown): boolean;
export function splitGeopolitics(articles: unknown, mode: string): { engine: unknown[]; geopolitics: unknown[] };
export const GEOPOLITICS_RULE: string;
export function withGeopoliticsForDisplay(items: unknown, geopolitics: unknown): Record<string, unknown>[];
