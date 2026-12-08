import type { ConfluenceRecord } from "./technical-confluence.d.mts";
// SW2 (owner 2026-12-06): the record shape of the two composite witness cards, Macro (the fundamental voice) and Technical
// (the rule-based chart-reading voice), published ahead of the engine change so Nexus can build Fundamental > Analysis and
// Technical > Analysis against it (khu7). A sample record: test/fixtures/witness-parts-sample.json. Price-free: every field
// is a lean, a weight, a word, a timeframe, an id or a bar time; the UI joins `refs` to the existing view endpoints to draw.

/** A part's state at the decision: counted fresh, too old, not there, or shown as context only. */
/** "voted_elsewhere" (SW2 addendum 5): every object of the part votes via Strategy agents; it does not count. */
export type WitnessPartStatus = "fresh" | "stale" | "absent" | "context" | "voted_elsewhere";

/** The timeframes a part reads. */
export type WitnessTf = "1m" | "5m" | "15m" | "1H" | "4H" | "1D";

/** The page a ref points to (its existing view endpoint). */
export type WitnessRefView = "zones" | "structure" | "liquidity" | "amd" | "orb" | "patterns" | "harmonics";

/**
 * One object that decided (part of) a part's lean: by id or bar time, never a price. `excluded_by` names the live strategy
 * agent whose plan trades this object at this decision (one object, one vote: it counts there, not here); the UI draws it
 * labelled "voted via Strategy agents".
 */
export interface WitnessRef {
  view: WitnessRefView;
  tf?: WitnessTf;
  /** The object's id in its view (a zone, a pattern, a harmonic). */
  id?: string;
  /** structure: "BOS" | "CHoCH" (and their "+" forms as the structure view writes them). */
  event?: string;
  /** structure, amd: the close of the bar that made it (ISO). */
  bar_time?: string;
  /** liquidity: the sweep's time (ISO). */
  sweep_time?: string;
  /** amd: the phase read. */
  phase?: string;
  /** session: "london" | "new_york", and the session's date (YYYY-MM-DD). */
  session?: string;
  date?: string;
  /** patterns: "confirmed" | "forming" | "invalidated" | "expired" ...; harmonics: the stage. */
  status?: string;
  stage?: string;
  /** zones: "support" | "resistance" (the nearest each side decides the lean). */
  role?: string;
  /** This object's own contribution to the part's lean, before the part's TF weight. */
  lean?: number;
  /** The live agent whose plan trades it at this decision; absent when it votes here. */
  excluded_by?: string;
}

/** One part of a composite card. */
export interface WitnessPart {
  /** The part's lean in [-1, 1] (null when absent). */
  lean: number | null;
  side: "BULLISH" | "BEARISH" | "NEUTRAL";
  /** Its own weight (the tuner's key for it, after the card cap); 0 when it does not count. */
  weight: number;
  /** Its share of the card's counted weight (0 when it does not count). */
  share: number;
  status: WitnessPartStatus;
  /** Whether it counts in the quorum. False for "context" (the macro room's narrative) and for absent or stale parts. */
  counts: boolean;
  /** When it was read (ISO), or null. */
  at: string | null;
  /** A short plain reason, no prices. */
  reason: string;
  /** The timeframes it read. */
  tf: WitnessTf[];
  /** Each timeframe's contribution, where the part blends timeframes (patterns, harmonics, structure). */
  tf_leans?: Partial<Record<WitnessTf, number>>;
  /** The objects that decided it (one per contributing object). */
  refs: WitnessRef[];
  /** The tuner's key for this part's weight (Aether tunes it). */
  key: string;  /** SW2 addendum 5: the strategy agent its objects vote through, when status is "voted_elsewhere". */
  voted_elsewhere?: string;
}

/** The Macro card's parts: hard data votes; the room is the narrative (context, counts: false). */
export interface MacroParts {
  drivers: WitnessPart;
  calendar: WitnessPart;
  news: WitnessPart;
  room: WitnessPart;
}

/** The Technical card's parts. */
export interface TechnicalParts {
  trend_tf: WitnessPart;
  /** Zones & key levels: one part (the same source). */
  zones: WitnessPart;
  regime: WitnessPart;
  session: WitnessPart;
  structure: WitnessPart;
  liquidity: WitnessPart;
  amd: WitnessPart;
  patterns: WitnessPart;
  harmonics: WitnessPart;
}

/** A composite witness card as the decision record stores it (decision.witnesses[]). */
export interface CompositeWitnessCard<P> {
  key: "MACRO" | "TECHNICAL";
  label: "Macro" | "Technical";
  role: string;
  /** The sum of the counting parts' weights (capped at WITNESS_MAX_WEIGHT, the parts scaled down in proportion). */
  weight: number;
  available: boolean;
  stale: boolean;
  /** The weight-blended lean of the counting parts. */
  lean: number | null;
  side: "BULLISH" | "BEARISH" | "NEUTRAL";
  counts: boolean;
  summary: string | null;
  at: string | null;
  parts: P;
}

export type MacroCard = CompositeWitnessCard<MacroParts>;
/** SW3 step 2: the Technical card carries its confluence (price-free) while TECH_CONFLUENCE_MODE is record or on. */
export type TechnicalCard = CompositeWitnessCard<TechnicalParts> & { confluence?: ConfluenceRecord };

/** The slim viewer-safe read of the latest decision's two cards (GET /api/decision/parts). */
export interface DecisionParts {
  decision_key: string;
  bar_close: string;
  witness_rule: string;
  macro: MacroCard | null;
  technical: TechnicalCard | null;
}
