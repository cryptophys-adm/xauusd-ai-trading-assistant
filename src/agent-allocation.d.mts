export const ALLOCATION_RULES: Readonly<Record<string, any>>;
export const ALLOCATION_STATE_KEY: string;
export const ROOM_TIMEFRAME: Readonly<Record<string, string>>;
export function allocationEnabled(env: unknown): boolean;
export function readAllocationState(env: unknown): Promise<{ rooms: Record<string, Record<string, any>> }>;
export function rosterSplit(roster: string[], roomState: unknown): { live: string[]; benched: string[] };
export function readAllocationEvents(db: unknown, options?: { limit?: number }): Promise<Record<string, any>[]>;
