import type { CompositeWitnessCard, DecisionParts, WitnessPart } from "./witness-parts.d.mts";

export const CARD_MAX_WEIGHT: number;
export const PART_MIN_WEIGHT: number;
export const MACRO_PARTS: Readonly<Record<"drivers" | "calendar" | "news" | "room", string>>;
export const MACRO_CONTEXT_PARTS: readonly string[];
export const TECHNICAL_PARTS: Readonly<Record<string, string>>;
export const TECH_NEW_PART_WEIGHT: number;
export const MACRO_CALENDAR_WEIGHT: number;
export const COMPOSITE_GROUPS: Readonly<Record<"MACRO" | "TECHNICAL", readonly string[]>>;
export const PART_KEYS: readonly string[];
export function sideOf(v: number | null | undefined): "BULLISH" | "BEARISH" | "NEUTRAL";
export function partOf(key: string, weight: number, input?: Record<string, unknown>): WitnessPart;
export function votedElsewhere(part: WitnessPart, agent: string): WitnessPart;
export function compositeCard(input: { key: string; label: string; role: string; parts: Record<string, WitnessPart>; summary?: string | null; extra?: Record<string, unknown> }): CompositeWitnessCard<Record<string, WitnessPart>> & Record<string, unknown>;
export function sw2Weights(w: Record<string, number>): Record<string, number>;
export function sw2MacroWeights(w: Record<string, number>): Record<string, number>;
export function sw2TechnicalWeights(w: Record<string, number>): Record<string, number>;
export function keyFloor(key: string, floor: number): number;
export function slimCompositeCard(card: unknown): CompositeWitnessCard<Record<string, WitnessPart>> | null;
/** SW2: the latest decision's Macro and Technical cards with their parts (GET /api/decision/parts), viewer-safe. */
export function decisionPartsOf(decision: unknown): DecisionParts | null;
export function compositeQuorumParts(card: unknown): Array<Record<string, unknown>>;
export function splitComposite(card: unknown): Array<Record<string, unknown>>;
export function assembleComposite(cards: unknown[], options: { key: string; label: string; role: string; partsMap: Record<string, string>; context?: string[] }): unknown[];
export function assembleMacro(cards: unknown[]): unknown[];
export function assembleTechnical(cards: unknown[]): unknown[];
export function compositeBoundsProblems(w: Record<string, number>, bounds: { min: number; max: number }): string[];
export function witnessByKey(cards: unknown[], key: string): Record<string, unknown> | null;
