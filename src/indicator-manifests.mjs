// P2 of RFC_INDICATOR_AGENT_PLATFORM §9 (owner go 2026-11-07): one manifest per indicator agent.
//
// A manifest wraps an existing engine, HUD or desk without changing any hashed file: it names the
// agent, its family, the Pine section it reads (or the builtin it reproduces), the parity identity
// that can approve it, the rooms it speaks in, the subjects outcome scoring records for it, the
// state fields the stuck-state detector watches, and its shadow family. The rosters (HUD_NAMES,
// HUD_IDS in hud-reading.mjs) and the agent families (reputation.mjs) are generated from here;
// GET /api/indicator-agents joins the manifests with the live registry, scorecards, stuck states
// and shadow versions (indicator-registry.mjs).
//
// kind:      engine (a parity-checked local port of a Pine indicator), library (shared code with
//            no webhook of its own), hud (one agent per Pine HUD section), indicator (a new
//            indicator agent added through this path, P6; carried by the HUD snapshot like a HUD),
//            desk (a room agent that reads several sources), moderator.
// reference: pine_ssot (pinescript/ssot, parity through its TradingView alert), pine_candidate
//            (a candidate alert in pinescript/candidates), builtin (a TradingView built-in),
//            none (no comparator: read as not yet calibrated).
// lifecycle: computed false is "not_computed"; otherwise the registry decides (indicator-registry).
// dismantled: the agent no longer speaks in any room (rooms: []); its HUD section is still computed
//            in the snapshot (the R37 funnel stays a confirmation source of the 1H/4H/D1 rooms). { on, why, why_en? }:
//            `why` is the record (the owner's own words where they were quoted); `why_en` is its English reading for
//            the Wiki, present where `why` is not plain English.
// name / formerly (MN1, owner 2026-12-15, docs/METRIC_NAMING.md section 1): `name` is the display name in standard quant
//            terms; `formerly` is the Pine HUD name it replaced (null when unchanged), which the Wiki lists and which
//            still resolves a stored message or a rebuttal target that carries it. Display only: the id, kind, rooms,
//            identities and family of every agent are unchanged, so scores and stored rows keep their keys. No name
//            carries a word the public page's filter refuses (owner 2026-12-15: "Ganti label tanpa kata itu"; ORDER_WORDING
//            and PRICE_LIKE of src/public-projection.mjs), so "Setup Readiness", never "Entry Readiness".

export const MANIFEST_VERSION = "cryptophys.indicator-manifest.v1";

const R38 = "pinescript/ssot/The-Prophet-v7.02-R38.txt";
const GMI = "pinescript/ssot/Global-Multiverse-Interceptor-v12.70.txt";
const MIZAN = "pinescript/ssot/CryptophysMizanLib-uploaded.txt";
const GMI_HUD_CANDIDATE = "pinescript/candidates/Global-Multiverse-Interceptor-v12.70.hud.v1.txt";
const ALL_ROOMS = Object.freeze(["M15", "H1", "H4", "D1"]);
// The English reason of the four HUD agents dismantled on 2026-11-11 (their `why` keeps the owner's own words as the
// record; the Wiki is English only, so GET /api/wiki/metrics gives `why_en` where a manifest has one).
const DISMANTLED_NEUTRAL = "Dismantled by the owner on 2026-11-11: neutral in 87 to 97 percent of about 190 War Room openings on the 15m chart, never a BUY or SELL.";
// The zones of a volume-pivot candle (owner 2026-12-15: "Volume-Pivot Zones", not "Supply/Demand Zones": Nexus already
// has a "Supply & Demand" page for the key-level zones, a different source). One constant for the two seats named after it.
export const VOLUME_PIVOT_ZONES = "Volume-Pivot Zones";
const m = (o) => Object.freeze({ computed: true, rooms: [], scored: [], stuck_prefix: null, shadow_family: null, identity: null, hud_identity: null, reference: "none", formerly: null, ...o });

export const MANIFESTS = Object.freeze([
  // Engines: local ports approved by parity with the TradingView alerts.
  m({ id: "prophet_r38", kind: "engine", name: "Prophet R38", family: "structure", source: { indicator: "Prophet R38", pine: R38 }, reference: "pine_ssot", identity: "prophet", hud_identity: "prophet_hud", scored: ["indicator:prophet_r38"], stuck_prefix: "prophet_r38.", shadow_family: "prophet_r38" }),
  m({ id: "prophet_r37", kind: "engine", name: "Prophet R37 (GMI shared core)", family: "structure", source: { indicator: "GMI v12.70 (embedded Prophet R37)", pine: GMI }, reference: "pine_ssot", identity: "prophet", scored: ["indicator:prophet_r37"], stuck_prefix: "prophet_r37.", shadow_family: "prophet_r37" }),
  m({ id: "gmi_v12_70", kind: "engine", name: "GMI v12.70", family: "trend", source: { indicator: "GMI v12.70", pine: GMI }, reference: "pine_ssot", identity: "gmi", scored: ["indicator:gmi_v12_70"], stuck_prefix: "gmi_v12_70.", shadow_family: "gmi_v12_70" }),
  m({ id: "mizan", kind: "library", name: "Shared Indicator Library", formerly: "CryptophysMizanLib", family: "library", source: { indicator: "CryptophysMizanLib", pine: MIZAN }, reference: "pine_ssot", identity: "mizan" }),

  // HUD agents: one per Pine HUD section (owner decision 2026-11-05: agent name = HUD name; renamed to standard terms
  // on 2026-12-15, the HUD name kept as `formerly`).
  m({ id: "r37_funnel", kind: "hud", name: "Signal Confirmation Gate", formerly: "R37 Funnel", family: "structure", source: { indicator: "Prophet R38", pine: R38, section: "funnel_table" }, reference: "pine_ssot", hud_identity: "prophet_hud", dismantled: { on: "2026-11-11", why: "owner: dismantle sekarang; 15m War Room 2026-11-08..11: NEUTRAL in 87-97 % of about 190 openings, never a BUY or SELL", why_en: DISMANTLED_NEUTRAL }, rooms: [] }),
  m({ id: "prophet", kind: "hud", name: "Momentum & Divergence (Composite Stochastic)", formerly: "Prophet", family: "structure", source: { indicator: "Prophet R38", pine: R38, section: "hud" }, reference: "pine_ssot", hud_identity: "prophet_hud", rooms: ALL_ROOMS }),
  m({ id: "trade_management", kind: "hud", name: "Confluence & Setup Readiness", formerly: "Trade Management", family: "execution", source: { indicator: "Prophet R38", pine: R38, section: "trade_management_hud" }, reference: "pine_ssot", rooms: ALL_ROOMS }),
  m({ id: "interstellar_eyes", kind: "hud", name: "Camarilla Levels (Multi-Timeframe)", formerly: "The Interstellar Eyes", family: "levels", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_main col 0" }, rooms: ALL_ROOMS }),
  m({ id: "kinetic_engine", kind: "hud", name: "Trend Slope & Dispersion", formerly: "Kinetic Engine (TVA)", family: "trend", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_main col 7" }, rooms: ALL_ROOMS }),
  m({ id: "fabio_amt", kind: "hud", name: "Volume Profile (POC / Value Area)", formerly: "Fabio AMT Sensors", family: "volume", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_main col 9" }, rooms: ALL_ROOMS }),
  m({ id: "chronos_matrix", kind: "hud", name: "Sessions & Central Pivot Range", formerly: "Chronos Matrix", family: "levels", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_aegis top" }, reference: "pine_ssot", rooms: ALL_ROOMS }),
  m({ id: "aegis_footprint", kind: "hud", name: `Volume Delta & ${VOLUME_PIVOT_ZONES}`, formerly: "Aegis Footprint Matrix", family: "order flow", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_aegis lower" }, reference: "pine_ssot", hud_identity: "prophet_hud", rooms: ALL_ROOMS }),
  m({ id: "tactical_muscles", kind: "hud", name: "Momentum Percentile (PPO Rank)", formerly: "Tactical Muscles", family: "momentum", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_tdm section 1" }, rooms: ALL_ROOMS }),
  m({ id: "macro_aether", kind: "hud", name: "Multi-Timeframe Statistics & Cross-Asset Monitor", formerly: "Macro & Aether Sensors", family: "macro", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_tdm section 2" }, rooms: ALL_ROOMS }),
  m({ id: "gabfx_price_action", kind: "hud", name: "Quasimodo & S/R Flip Levels", formerly: "GABFX Price Action", family: "price action", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_tdm section 3" }, dismantled: { on: "2026-11-11", why: "owner: dismantle sekarang; 15m War Room 2026-11-08..11: NEUTRAL in 87-97 % of about 190 openings, never a BUY or SELL", why_en: DISMANTLED_NEUTRAL }, rooms: [] }),
  m({ id: "playbook_execution", kind: "hud", name: "Signal Layers (Regime / Structure / Delta / Exhaustion)", formerly: "Playbook Execution", family: "execution", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_tdm section 4" }, dismantled: { on: "2026-11-11", why: "owner: dismantle sekarang; 15m War Room 2026-11-08..11: NEUTRAL in 87-97 % of about 190 openings, never a BUY or SELL", why_en: DISMANTLED_NEUTRAL }, rooms: [] }),
  m({ id: "decision_matrix", kind: "hud", name: "Composite Signal & Confluence Filter", formerly: "Decision Matrix", family: "trend", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_tdm section 5" }, reference: "pine_ssot", rooms: ALL_ROOMS }),
  // Comparator (2026-11-07): the GMI HUD candidate alert (gmi_v12_70_hud); its gmi_hud identity was retired in S4 (2026-11-28).
  m({ id: "grid_bot_protocol", kind: "hud", name: "Grid Suitability Index", formerly: "Grid Bot Protocol", family: "execution", source: { indicator: "GMI v12.70", pine: GMI, section: "hud_tdm section 6", candidate: GMI_HUD_CANDIDATE }, reference: "pine_candidate", dismantled: { on: "2026-11-11", why: "owner: dismantle sekarang; 15m War Room 2026-11-08..11: NEUTRAL in 87-97 % of about 190 openings, never a BUY or SELL", why_en: DISMANTLED_NEUTRAL }, rooms: [] }),

  // New indicator agents (P6, owner decision 4, 2026-11-07: Supertrend first, then Order Block).
  // No comparator alert yet: their readings are formulas of verified bars or engine internals.
  m({ id: "supertrend", kind: "indicator", name: "Supertrend (ATR 10, x3)", formerly: "Supertrend", family: "trend", source: { indicator: "TradingView built-in ta.supertrend(3, 10)", builtin: "ta.supertrend" }, reference: "builtin", rooms: ALL_ROOMS, scored: ["indicator:supertrend"] }),
  m({ id: "order_blocks", kind: "indicator", name: VOLUME_PIVOT_ZONES, formerly: "Order Blocks", family: "order flow", source: { indicator: "Prophet R38 order-block filter and GMI v12.70 Aegis validated blocks", pine: R38 }, rooms: ALL_ROOMS }),

  // Desks: room agents that read several sources (src/war-room.mjs, src/timeframe-threads.mjs).
  m({ id: "m15", kind: "desk", name: "15m Desk", family: "timeframe desk", source: { indicator: "Prophet R38, Prophet R37, GMI v12.70 (15m records)" }, reference: "pine_ssot", identity: "prophet", rooms: ["M15"] }),
  m({ id: "h1", kind: "desk", name: "1H Desk", family: "timeframe desk", source: { indicator: "Prophet R38, Prophet R37, GMI v12.70 (1H records)" }, reference: "pine_ssot", identity: "prophet", rooms: ["H1"] }),
  m({ id: "h4", kind: "desk", name: "4H Desk", family: "timeframe desk", source: { indicator: "Prophet R38, Prophet R37, GMI v12.70 (4H records)" }, reference: "pine_ssot", identity: "prophet", rooms: ["H4"] }),
  m({ id: "d1", kind: "desk", name: "D1 Desk", family: "timeframe desk", source: { indicator: "Prophet R38, Prophet R37, GMI v12.70 (D1 records)" }, reference: "pine_ssot", identity: "prophet", rooms: ["D1"] }),
  m({ id: "htf", kind: "desk", name: "Higher-Timeframe Desk", family: "higher timeframe", source: { indicator: "the next higher room's conclusion" }, dismantled: { on: "2026-11-09", why: "retired when M15, H1, H4 and D1 became independent rooms; kept only to name stored messages" }, rooms: [] }),
  m({ id: "news", kind: "desk", name: "News Analyst", family: "fundamentals", source: { indicator: "News Daily" }, rooms: ALL_ROOMS }),
  m({ id: "technical", kind: "desk", name: "Technical Analyst", family: "price action", source: { indicator: "closed candles of the room's chart" }, rooms: ALL_ROOMS }),
  m({ id: "risk", kind: "desk", name: "Risk Manager", family: "risk", source: { indicator: "volatility, confirmations, conflicts" }, rooms: ALL_ROOMS }),
  // Owner 2026-11-12: "Projection Agent sekarang harus masuk ke room"; owner 2026-12-13: "setuju, hapus projection". It
  // left every room on 2026-12-14 (benched in M15, H1 and H4 since November). Not the Key Level Agent's projection
  // levels (src/level-readers.mjs, src/key-level-agent.mjs reader "projection"), nor the HUD chart plane's projection
  // (Fibonacci, cone, trendlines): both stay.
  m({ id: "projection", kind: "desk", name: "Projection Agent", family: "projection", source: { indicator: "Fibonacci, the probability cone, trendlines and the chart patterns of the room's chart" }, dismantled: { on: "2026-12-14", why: "left every room (owner 2026-12-13: \"setuju, hapus projection\"); kept only to name stored messages and scores", why_en: "Removed from every room by the owner on 2026-12-14; kept only to name stored messages and scores." }, rooms: [] }),
  m({ id: "moderator", kind: "moderator", name: "Moderator", family: "moderator", source: { indicator: "the room's bus, Consensus Discussion and crowd line" }, rooms: ALL_ROOMS })
]);

const byId = new Map(MANIFESTS.map((x) => [x.id, x]));
export const manifestOf = (id) => byId.get(id) ?? null;

/** The former display name of an agent (the Pine HUD name before 2026-12-15), or null when it was not renamed. */
export const formerNameOf = (id) => byId.get(id)?.formerly ?? null;

const bare = (name) => String(name ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
/**
 * Other spellings that still name an agent, besides its id and display name: the display name without its trailing
 * parenthetical ("Volume Profile" for "Volume Profile (POC / Value Area)") and the former name with and without its own
 * ("Kinetic Engine (TVA)", "Kinetic Engine"). A model's answer or a stored message that carries one resolves to the id.
 */
export function agentAliases(id) {
  const x = byId.get(id);
  if (!x) return [];
  return [...new Set([bare(x.name), x.formerly, bare(x.formerly)].filter((n) => n && n !== x.name))];
}

/** The agents carried by the HUD snapshot (HUD sections and P6 indicators), in manifest order (hud-reading.mjs HUD_NAMES / HUD_IDS). */
export const HUD_MANIFESTS = Object.freeze(MANIFESTS.filter((x) => x.kind === "hud" || x.kind === "indicator"));

/** Agent families (reputation.mjs): every HUD, desk and the moderator. */
export const MANIFEST_FAMILIES = Object.freeze(Object.fromEntries(MANIFESTS.filter((x) => x.kind !== "engine" && x.kind !== "library").map((x) => [x.id, x.family])));
