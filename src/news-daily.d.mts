export function newsDailyEnabled(env: unknown): boolean;
export function runNewsDaily(env: unknown, options?: { now?: number }): Promise<Record<string, unknown>>;
export function readNewsDaily(db: unknown, options?: { geopoliticsForDisplay?: boolean }): Promise<Record<string, unknown> | null>;
export function collectDailyGeopolitics(db: unknown, now?: number): Promise<Record<string, unknown>[]>;
