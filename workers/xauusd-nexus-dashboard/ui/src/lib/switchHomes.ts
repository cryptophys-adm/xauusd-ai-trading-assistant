// System › Master Switch (owner 2026-12-11, relayed: "pindahkan semua feature switch ke masing-masing kartu, kecuali master
// switch tetap di setting ganti nama dari feature switch menjadi master switch"). Pure: every row of the switch
// store's GET (lib/featureSwitches.ts FS_PATH) has one home. MASTER_KEYS start or stop a whole engine or brake the system and live on
// Master Switch; every other row lives on the card of the page it changes (the Orchestrator-approved mapping of
// 2026-12-11). A page's rows leave Master Switch in the PR that puts them on that page's card (`moved`); until then they
// stay on Master Switch. test/nexus-master-switch.test.mjs holds the union of MASTER_KEYS and every home's keys equal to
// the registry (the AI Worker's FEATURE_SWITCHES), each key exactly once.

/** The switches that stay on Master Switch. ALGO_LABS_MODE is also mirrored on the Algo Labs rack (the same row). */
export const MASTER_KEYS = ["ALGO_LABS_MODE", "RSI_BREAKER_MODE"] as const;

export type SwitchHome = {
  /** The page's nav key (AppShell NAV_GROUPS), "" for the War Room. */
  page: string;
  label: string;
  href: string;
  /** The card on that page. */
  card: string;
  keys: readonly string[];
  /** true once the page's card controls these rows; they then leave Master Switch. */
  moved: boolean;
};

/** Importance order (NO1), one entry per card. */
export const SWITCH_HOMES: readonly SwitchHome[] = [
  { page: "", label: "War Room", href: "/#/", card: "Controls", moved: true,
    keys: ["ENTRY_ZONE_MODE", "LIMIT_SIGNAL_MODE", "LIMIT_RR_MODE", "LIMIT_TP_MAX_R", "TREND_CONTINUATION_MODE"] },
  { page: "councils", label: "Councils", href: "/#/councils", card: "Councils", moved: true, keys: ["CFC_MODE"] },
  { page: "audit", label: "Decision Journal", href: "/#/audit", card: "Corrections", moved: true, keys: ["OWNER_CORRECTIONS", "METRIC_REBUTTAL"] },
  { page: "omega", label: "Omega", href: "/#/omega/setup/switches", card: "Entry orders", moved: true,
    keys: ["limit_first", "limit_first_conf", "limit_supersede", "LIMIT_FIRST_DISCIPLINE_MODE"] },
  { page: "omega", label: "Omega", href: "/#/omega/setup/switches", card: "Position Manager", moved: true,
    keys: ["profit_lock_gate", "change_thresholds", "pm_fast_1m", "reentry_1m", "cd_gate", "zone_mgmt", "zone_sd", "PM_LINES_OFF", "PM_REFUSAL_THROTTLE_MODE"] },
  { page: "gating", label: "Risk Gates", href: "/#/gating/setup", card: "Gate nodes", moved: true,
    keys: ["PRE_COUNCIL_GATES_MODE", "COUNCIL_CONF_RETRY", "COUNCIL_SKIP_BLOCKED", "SCALP_HORIZON_WEIGHTS_MODE", "DECIDE_PRICE_GATE_MODE",
      "SMC_CONFIRM_MODE", "FRESH_PATTERN_MODE", "ROOM_BREAKOUT_WAIVE", "SQUEEZE_GUARD", "RANGE_CELL_GATE", "CELL_GATE_MIN_SETUPS",
      "CELL_GATE_MIN_MEAN_R", "CELL_GATE_EVIDENCE_MODE", "STRATEGY_VETOES_OFF", "TP1_KEY_ZONE_MODE", "TP1_MIN_R", "GRID_ADAPT_MODE"] },
  { page: "technical-analysis", label: "Analysis", href: "/#/technical-analysis", card: "Confluence", moved: true,
    keys: ["TECH_CONFLUENCE_MODE", "TC_CONF_DROP_MODE", "TC_KEY_LEVEL_MODE", "TC_STRATEGY_MODE", "TC_PM_MODE"] },
  { page: "algo-labs", label: "Algo Labs", href: "/#/algo-labs", card: "Switch rack", moved: true, keys: ["AL_INTEGRATION", "ALGO_LABS_SELF_DEFENSE_ENFORCE"] },
  { page: "structure", label: "Market Structure", href: "/#/structure", card: "Structure", moved: true, keys: ["MSS_WITNESS_MODE", "SMC_STRUCTURE_MODE", "ICT_SETUP_MODE"] },
  { page: "zones", label: "Supply & Demand", href: "/#/zones/setup", card: "Zones", moved: true,
    keys: ["ZONE_PRIORITY", "ZONE_AHEAD_MODE", "SMC_ZONE_AHEAD_MODE", "KEY_LEVEL_ZONE_TYPES", "ZONE_AIM_OFF", "ZONE_AIM_TP", "ZONE_SOURCES_OFF",
      "ZONE_READINGS", "KEY_LEVEL_SET", "SD_LEVELS", "WORN_ZONE_OBSTACLE_MODE"] },
  { page: "liquidity", label: "Liquidity", href: "/#/liquidity", card: "Liquidity", moved: true,
    keys: ["LIQUIDITY_WITNESS", "LENS_ROOM_LINE", "LENS_LEVEL_READINGS", "SL_LIQUIDITY_BUFFER_MODE"] },
  { page: "amd", label: "AMD Cycle", href: "/#/amd", card: "AMD", moved: true, keys: ["AMD_MODE", "AMD_MANIPULATION_GUARD_MODE", "AMD_GUARD_SCOPE", "AMD_CORROBORATION_MODE"] },
  { page: "patterns", label: "Chart Patterns", href: "/#/patterns", card: "Patterns", moved: true, keys: ["CHART_PATTERNS_MODE"] },
  { page: "harmonics", label: "Harmonics", href: "/#/harmonics", card: "Harmonics", moved: true,
    keys: ["HARMONIC_PATTERNS_MODE", "HARMONIC_PRZ_LEVEL_MODE", "HARMONIC_NAV_MODE", "HARMONIC_1M_PRZ_MODE"] },
  { page: "orb", label: "Opening Range (ORB)", href: "/#/orb", card: "Router", moved: true, keys: ["ORB_REGIME_ROUTER_MODE"] },
  { page: "calendar", label: "Economic Calendar", href: "/#/calendar", card: "Blackout", moved: true,
    keys: ["CALENDAR_CONTRARIAN", "BLACKOUT_BEFORE_MINUTES", "BLACKOUT_AFTER_MINUTES", "EVENT_TRIGGER_MODE"] },
  { page: "news", label: "News", href: "/#/news", card: "Geopolitics", moved: true, keys: ["NEWS_GEOPOLITICS_MODE"] },
  { page: "shadow", label: "Shadow Testing", href: "/#/shadow", card: "Evidence", moved: true, keys: ["MODE_SHADOW_EVIDENCE", "MODE_PROBATION"] },
  { page: "aether", label: "Aether", href: "/#/aether", card: "Knowledge", moved: true, keys: ["SHADOW_KNOWLEDGE_ENABLED", "KNOWLEDGE_VERDICT_POSTS"] },
  { page: "strategy", label: "Strategy Agents", href: "/#/strategy", card: "Agents", moved: true, keys: ["STRATEGY_AGENTS_LIVE", "AGENT_POLICY_MODE", "AGENT_VETO_RULE"] },
  { page: "model", label: "Model Lab", href: "/#/model/setup", card: "Models", moved: true,
    keys: ["CLAUDE_SHADOW", "COUNCIL_SHADOW_MODELS", "SHADOW_MODEL_ROUTER", "ROUTER_DECISION", "ROUTER_TEXT", "CONFIDENCE_CALIBRATION_MODE",
      "MODEL_GBM_CONNECT", "RSI_MODE", "RSI_META_MODE", "OUTCOME_SCORING_V4_MODE"] },
  { page: "tau-clock", label: "Activity Clock", href: "/#/tau-clock/setup", card: "Setup", moved: true, keys: ["TAU_CLOCK_MODE"] },
];

const HOME_OF = new Map<string, SwitchHome>(SWITCH_HOMES.flatMap((h) => h.keys.map((k) => [k, h] as const)));

/** The card a row lives on (null for a master row or a key not in the mapping). */
export const homeOf = (key: string): SwitchHome | null => HOME_OF.get(key) ?? null;

/** Every key a page's cards hold (or one card's, by its name), in the mapping's order (components/SwitchCard.tsx). */
export const homeKeys = (page: string, card?: string): string[] =>
  SWITCH_HOMES.filter((h) => h.page === page && (card == null || h.card === card)).flatMap((h) => [...h.keys]);

/** A row shown on Master Switch: a master row, a row whose page has no card yet, or a key the mapping does not know. */
export function onMaster(key: string): boolean {
  if ((MASTER_KEYS as readonly string[]).includes(key)) return true;
  const h = homeOf(key);
  return h == null || !h.moved;
}

export const MASTER_GROUP = { id: "master", label: "Master" } as const;

/**
 * The GET payload with only the rows Master Switch shows: the master rows in their own group first (MASTER_GROUP), then
 * the rows not moved yet in their own groups (viewer and time unchanged).
 */
export function masterPayload(d: any): any {
  if (d == null || typeof d !== "object" || !Array.isArray(d.switches)) return d;
  const isMaster = (k: unknown) => (MASTER_KEYS as readonly unknown[]).includes(k);
  const switches = d.switches
    .filter((r: any) => typeof r?.key === "string" && onMaster(r.key))
    .map((r: any) => (isMaster(r.key) ? { ...r, group: MASTER_GROUP.id } : r));
  const groups = [MASTER_GROUP, ...(Array.isArray(d.groups) ? d.groups.filter((g: any) => g?.id !== MASTER_GROUP.id) : [])];
  return { ...d, groups, switches };
}

/** The pages whose cards hold rows now, each once with its row count among the rows the payload has. */
export function movedHomes(d: any): { label: string; href: string; count: number }[] {
  const have = new Set<string>(Array.isArray(d?.switches) ? d.switches.map((r: any) => r?.key) : []);
  const out = new Map<string, { label: string; href: string; count: number }>();
  for (const h of SWITCH_HOMES) {
    if (!h.moved) continue;
    const n = h.keys.filter((k) => have.has(k)).length;
    if (!n) continue;
    const cur = out.get(h.href) ?? { label: h.label, href: h.href, count: 0 };
    cur.count += n;
    out.set(h.href, cur);
  }
  return [...out.values()];
}

export type EngineTone = "ok" | "late" | "fault" | "off";
export type EngineTile = { key: "omega" | "shadow" | "feed"; label: string; value: string; tone: EngineTone; href: string; title: string };

/**
 * The engine masters that are not feature-switch rows (Orchestrator 2026-12-11, option A): a status tile each, linking to
 * the page whose control changes it. No write here. The reads are StatusMarquee's: GET /api/organism/status (Omega
 * control) for everyone, GET /omega/api/shadow-mode and /omega/api/feed-fallback for the owner only.
 */
export function engineTiles({ organism, shadow, feedFallback, owner }: { organism?: any; shadow?: any; feedFallback?: any; owner: boolean }): EngineTile[] {
  const om = organism?.organism?.omega;
  const control = typeof om?.control_mode === "string" && om.control_mode ? om.control_mode : null;
  const ownerOnly = owner ? "—" : "owner only";
  const sh = owner && shadow && typeof shadow === "object" && typeof shadow.mode === "string" ? shadow.mode : null;
  const ff = owner && feedFallback && typeof feedFallback === "object" ? (feedFallback.mode === "auto" ? "auto" : feedFallback.mode === "off" ? "off" : null) : null;
  return [
    { key: "omega", label: "Omega engine", value: control ?? "—", tone: control === "active" ? "ok" : control === "killed" ? "fault" : control ? "late" : "off", href: "/#/omega",
      title: "Omega's control mode (on, off, kill): changed on the Omega page" },
    { key: "shadow", label: "Shadow mode", value: sh ?? ownerOnly, tone: sh == null ? "off" : sh === "off" ? "late" : "ok", href: "/#/neurons",
      title: "The shadow models' kill: changed on Neuron Budget" },
    { key: "feed", label: "MT5 fallback", value: ff ?? ownerOnly, tone: ff === "auto" ? "ok" : "off", href: "/#/feeds",
      title: "The MT5 feed fallback: changed on Data Feeds" },
  ];
}
