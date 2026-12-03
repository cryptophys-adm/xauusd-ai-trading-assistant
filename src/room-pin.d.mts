export const ROOM_PIN_STEP: number;
export function checkRoomPin(mode: unknown, value: unknown): Record<string, any>;
export function roomPinLine(input: { mode: string; from: unknown; to: unknown; learner?: unknown; reset?: boolean }): string;
export function roomPinEvidence(replay: unknown, mode: string, value: number): Record<string, any> | null;
export function roomPinState(state: unknown): { mode: string | null; value: number; pinned: boolean; learner: number; since: string | null };
export function setRoomPin(env: unknown, input?: { mode?: unknown; value?: unknown; reset?: boolean; confirm?: boolean; from?: unknown; actor_sub?: string | null; now?: number; send?: ((text: string) => unknown) | null; replay?: unknown }): Promise<Record<string, any>>;
export function readRoomPins(env: unknown): Promise<Record<string, { value: number; source: string; learner: number; since: string | null }>>;
