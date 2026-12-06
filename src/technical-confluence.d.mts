// SW3 step 1 (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md): types for src/technical-confluence.mjs.

export type AnchorPart = "zones" | "harmonics" | "patterns" | "structure" | "liquidity" | "session";
export type TechConfluenceMode = "off" | "record" | "on";

/** A price anchor of a Technical part (engine-internal: it carries prices; never stored). */
export interface ConfluenceAnchor {
  part: AnchorPart;
  tf?: string | null;
  id?: string | null;
  /** +1 bullish, -1 bearish. */
  dir: number;
  low: number;
  high: number;
  /** The live strategy agent whose plan trades this object (it then never counts here). */
  excluded_by?: string;
}

export interface ConfluenceParams { link_atr: number; in_play_atr: number; pad_atr: number; step: number; max_mult: number; min_mult: number }

export interface ConfluenceCluster { low: number; high: number; members: Array<Required<Pick<ConfluenceAnchor, "part" | "dir" | "low" | "high">> & { tf: string | null; id: string | null }> }

export interface Confluence {
  status: "ok" | "no_anchor" | "no_atr" | "no_price" | "none_in_play";
  dir: number; n: number; m: number;
  parts_with: AnchorPart[]; parts_against: AnchorPart[];
  multiplier_with: number; multiplier_against: number;
  distance_atr: number | null;
  in_play: ConfluenceCluster | null;
  clusters_n: number;
}

/** decision.technical_confluence: price-free. */
export interface ConfluenceRecord {
  version: string;
  mode: TechConfluenceMode;
  status: Confluence["status"];
  in_play: {
    members: Array<{ part: AnchorPart; tf: string | null; id: string | null; dir: number }>;
    dir: number; n: number; m: number; parts_with: AnchorPart[]; parts_against: AnchorPart[];
    distance_atr: number | null; width_atr: number | null;
  } | null;
  clusters_n: number;
  multiplier: number;
  lean_linear: number | null;
  lean_confluence: number | null;
  applied: boolean;
}

export const TECH_CONFLUENCE_VERSION: string;
export const CONFLUENCE_PARAMS: Readonly<ConfluenceParams>;
export const ANCHOR_PARTS: readonly AnchorPart[];
export const TECH_CONFLUENCE_MODES: readonly TechConfluenceMode[];
export function techConfluenceMode(env: unknown): TechConfluenceMode;
export function usableAnchors(anchors: ConfluenceAnchor[], atr: number, params?: ConfluenceParams): ConfluenceCluster["members"];
export function clustersOf(anchors: ConfluenceCluster["members"], atr: number, params?: ConfluenceParams): ConfluenceCluster[];
export function clusterVote(cluster: ConfluenceCluster): { dir: number; parts_with: AnchorPart[]; parts_against: AnchorPart[]; n: number; m: number };
export function confluenceOf(anchors: ConfluenceAnchor[], opts?: { price?: number; atr?: number; params?: ConfluenceParams }): Confluence;
export interface ConsumerCluster { low: number; high: number; dir: number; n: number; m: number; parts_with: AnchorPart[]; parts_against: AnchorPart[]; members: ConfluenceCluster["members"] }
export function confluenceClusters(anchors: ConfluenceAnchor[], opts?: { atr?: number; params?: ConfluenceParams }): ConsumerCluster[];
export const CONFLUENCE_RISK: Readonly<{ against_scale: number; min_k: number }>;
export function confluenceRiskScale(side: number, conf: Confluence | null, risk?: { against_scale: number; min_k: number }): number;
export function applyConfluence(lean: number | null, conf: Confluence | null): { lean: number | null; multiplier: number };
export function confluenceRecord(conf: Confluence | null, opts?: { mode?: TechConfluenceMode; lean_linear?: number | null; atr?: number | null }): ConfluenceRecord;

// SW3 step 2.
export function lastClosedClose(bars15: unknown[], now: number): number | null;
export function technicalAnchors(input?: { strategy?: unknown; technical?: Record<string, { anchors?: ConfluenceAnchor[] } | undefined> | null; session?: { anchor?: ConfluenceAnchor } | null; exclusions?: unknown; price?: number | null }): ConfluenceAnchor[];
