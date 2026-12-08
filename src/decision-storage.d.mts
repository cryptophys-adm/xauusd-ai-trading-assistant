export function patternsSha(patterns: unknown[]): Promise<string>;
export function compactRecord(record: Record<string, any>, sha: string | null, prev: { decision_key?: string; sha?: string | null; ref?: string | null } | null): Record<string, any>;
export function decisionJsonForStorage(db: any, record: Record<string, any>, barClose?: string): Promise<string>;
export function restoreRecord(d: Record<string, any>, rows?: unknown[]): Record<string, any>;
export function hydrateDecisions(db: any, decisions: Array<Record<string, any> | null>): Promise<Record<string, any>[]>;
export const CONFLUENCE_REF: Readonly<{ $ref: "technical_confluence" }>;
export function compactConfluence(record: Record<string, any>): Record<string, any>;
export function restoreConfluence(d: Record<string, any>): Record<string, any>;
