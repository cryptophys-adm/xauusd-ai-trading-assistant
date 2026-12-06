export const KEY_LEVEL_CONFLUENCE_VERSION: string;
export const ZONE_SET: string;
export const NO_CONFLUENCE_NOTE: string;
export function smcIctZonesOf(strategy: unknown): Array<Record<string, any>> | null;
export function smcTag(zone: unknown): string;
export function keyLevelConfluence(keyLevels: unknown, smcZones: unknown): Array<Record<string, any>>;
export function keyLevelConfluenceOf(strategy: unknown): { version: string; zone_set: string; zones: Array<Record<string, any>>; note: string | null } | null;
