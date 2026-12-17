// The Wiki's static text: the Architecture, Decision Pipeline, Execution and Switches pages and the Glossary's fixed
// terms, in this one typed module (the agents, their metrics and the council vocabulary are not here: they come from
// GET /api/wiki/metrics, lib/wikiMetrics.ts). It describes conventions and the order things happen in, never a live
// value: a threshold shown here is the code's default, and the page that shows the value in force is linked beside it.
// test/nexus-wiki.test.mjs pins the facts that must not drift to their source: the five Worker names and the bindings
// (the Wrangler files), the gate order and the thresholds (src/decision-engine.mjs and its gates), the intent kinds,
// the control modes, the push topics and the switch families (the registry's FEATURE_SWITCH_GROUPS).
// No price, account figure, address, id, broker or venue name is written here.

/** A term and its explanation; `code` is the identifier the code uses, shown in mono. */
export type WikiFact = { term: string; text: string; code?: string };
/** One row of an ordered list: an id the tests pin, the label shown and the explanation. */
export type WikiStep = { id: string; label: string; text: string; mode?: "always" | "switch" | "record" };

// ---------------------------------------------------------------- the six pages

export const WIKI_PAGES = [
  { key: "wiki-architecture", label: "Architecture", lead: "Five Workers, what each one owns and how a bar becomes an order." },
  { key: "wiki-agents", label: "Agents & Metrics", lead: "Every agent, what it reads and what each of its metrics computes, generated from the code." },
  { key: "wiki-pipeline", label: "Decision Pipeline", lead: "From the rooms to one decision per 15-minute bar, and every rule that can hold it." },
  { key: "wiki-execution", label: "Execution", lead: "How a decision becomes an order on the owner's terminal, and what can stop it." },
  { key: "wiki-switches", label: "Switches", lead: "The switch families and what off, record and on mean." },
  { key: "wiki-glossary", label: "Glossary", lead: "The words these pages use." }
] as const;
export type WikiPageKey = (typeof WIKI_PAGES)[number]["key"];

// ---------------------------------------------------------------- Architecture

/** The five production Workers, in the order docs/SSOT.md section 1 lists them. */
export const WORKERS: { name: string; title: string; role: string; owns: string }[] = [
  {
    name: "xauusd-ai-trading-assistant", title: "AI Worker",
    role: "Runs the rooms, the AI Decision Council, the Signal Ledger, the Position Manager and the Omega planner. Serves every read these pages show.",
    owns: "The database, the decision and snapshot cache, the room transcripts and the work queue."
  },
  {
    name: "xauusd-fundamental-news-ingestion", title: "News Worker",
    role: "Pulls fundamental news once an hour and answers the AI Worker's news reads.",
    owns: "Its own news cache."
  },
  {
    name: "xauusd-tradingview-pull-adapter", title: "Market data Worker",
    role: "Builds the bar series every minute, runs the local engines on it and sends their snapshots to the AI Worker. Serves the chart candles. Its name is historical.",
    owns: "The local computation: no other Worker computes an indicator."
  },
  {
    name: "xauusd-nexus-dashboard", title: "Nexus",
    role: "This dashboard: the pages, a read-only proxy to the AI Worker and the push hub that keeps open pages current.",
    owns: "The push hub. It stores no trading data."
  },
  {
    name: "xauusd-omega", title: "Omega",
    role: "The owner's execution-control page and the endpoints the bridge calls, mounted under /omega.",
    owns: "Nothing of its own: every action goes through the AI Worker's execution gateway."
  }
];

/** How the Workers reach each other: Service Bindings and one cross-script Durable Object, no shared secret. */
export const BINDINGS: { from: string; to: string; binding: string; kind: string; carries: string }[] = [
  { from: "xauusd-tradingview-pull-adapter", to: "xauusd-ai-trading-assistant", binding: "AI_WORKER", kind: "RPC", carries: "The local engines' snapshots and records." },
  { from: "xauusd-ai-trading-assistant", to: "xauusd-fundamental-news-ingestion", binding: "NEWS_INGESTION", kind: "RPC", carries: "News reads." },
  { from: "xauusd-nexus-dashboard", to: "xauusd-ai-trading-assistant", binding: "AI_WORKER", kind: "fetch", carries: "Every /api read of these pages. GET and HEAD only." },
  { from: "xauusd-nexus-dashboard", to: "xauusd-tradingview-pull-adapter", binding: "MARKET_DATA", kind: "RPC", carries: "Chart candles and feed diagnostics." },
  { from: "xauusd-nexus-dashboard", to: "xauusd-omega", binding: "OMEGA_PAGE", kind: "fetch", carries: "The Omega page and its API under /omega." },
  { from: "xauusd-omega", to: "xauusd-ai-trading-assistant", binding: "OMEGA", kind: "RPC", carries: "The execution gateway: overview, control, bridge sync." },
  { from: "xauusd-ai-trading-assistant", to: "xauusd-nexus-dashboard", binding: "PUSH_HUB", kind: "Durable Object", carries: "Each new room, thread and decision snapshot, pushed to open pages." },
  { from: "xauusd-omega", to: "xauusd-nexus-dashboard", binding: "PUSH_HUB", kind: "Durable Object", carries: "The Omega overview, to the owner's open Omega page only." }
];

/** The path of one bar, from the feed to the terminal. */
export const FLOW: WikiStep[] = [
  { id: "feed", label: "Feed", text: "A data-only bridge on the owner's terminal uploads closed bars through Omega. The AI Worker stores them as the bar corpus." },
  { id: "engines", label: "Local engines", text: "Every minute the Market data Worker builds the bar series and runs the local engines on each timeframe: deterministic ports of the frozen chart scripts." },
  { id: "snapshot", label: "HUD snapshot", text: "Each engine's readings for a closed bar are sent to the AI Worker as one snapshot and kept per timeframe." },
  { id: "rooms", label: "Rooms", text: "At each bar close a room meets for its timeframe: its agents read the snapshot of that timeframe only, state a claim, discuss it and the moderator writes the conclusion." },
  { id: "council", label: "Council", text: "At every 15-minute close the AI Decision Council reads all signal sources and answers BUY, SELL or WAIT with a confidence and its reasons." },
  { id: "gates", label: "Gates", text: "The answer passes the guardrails and gates in a fixed order. Any failure turns it into WAIT and the record says which rule held it." },
  { id: "record", label: "Decision record", text: "The decision is stored once per bar, published to the Signal Ledger and pushed to the open pages." },
  { id: "omega", label: "Omega", text: "When the execution bridge next syncs, the Omega planner reads the latest decision, the open positions and the owner's settings, and plans the intents." },
  { id: "terminal", label: "Owner's terminal", text: "The bridge hands the intents to the executor EA, which runs each one once and reports the result. Trading happens only there." }
];

/** Where things are kept. */
export const STORES: { kind: string; name: string; owner: string; holds: string }[] = [
  { kind: "D1", name: "DB", owner: "AI Worker", holds: "The decisions (one row per 15-minute bar), the bar corpus, the agents' thread messages, Omega's settings, intents and events, and the control audit." },
  { kind: "KV", name: "SIGNAL_CACHE", owner: "AI Worker and Market data Worker", holds: "The latest decision, the HUD snapshots, the 5-minute context, the execution control and the owner's switch overrides." },
  { kind: "KV", name: "KNOWLEDGE_BASE", owner: "AI Worker", holds: "The knowledge the agents may cite." },
  { kind: "KV", name: "NEWS_SHADOW", owner: "News Worker", holds: "Its news cache." },
  { kind: "R2", name: "ROOM_TRANSCRIPTS", owner: "AI Worker", holds: "The full room transcripts." },
  { kind: "Queue", name: "xauusd-webhook-events", owner: "AI Worker", holds: "The room and council work, one message per step." },
  { kind: "Durable Object", name: "PushHub", owner: "Nexus", holds: "The latest snapshot of each push topic and the open page connections." },
  { kind: "Files", name: "the owner's terminal", owner: "Bridge and EA", holds: "The intents to run and their results, exchanged as files between the bridge and the EA." }
];

/** The push hub's topics, as the Nexus Worker names them. */
export const PUSH_TOPICS: WikiFact[] = [
  { term: "war-room", text: "The 15-minute War Room as it concludes." },
  { term: "threads", text: "The 1H, 4H and D1 rooms as they conclude." },
  { term: "decision", text: "The decision of the bar." },
  { term: "algo-tick", text: "A price-only quote for the live charts, sent only while a chart is open." },
  { term: "omega-overview", text: "The Omega overview. Only Omega's own route serves it, after it checks who is asking." }
];

/** What "record only" covers: parts that compute and stamp their result and change no behaviour. */
export const RECORD_ONLY: WikiFact[] = [
  { term: "A switch on \"record\"", text: "The rule runs and stamps what it would have done on the decision. Nothing downstream reads the stamp to act." },
  { term: "Shadow agents and versions", text: "A shadow agent or indicator version is scored on every bar, shown under Shadow Testing, and never heard by the council." },
  { term: "Call for Councils", text: "A session the owner opens to ask the councils a question. It produces evidence and options and never changes trading." },
  { term: "These pages", text: "Nexus reads and shows. Every write is one of the owner's own controls, behind the owner's sign-in." }
];

/** The services outside this repository that the Workers are bound to. */
export const NEIGHBOURS: WikiFact[] = [
  { term: "Aether", text: "The knowledge and learning service. The AI Worker sends it what it learns from and reads its policy back; Nexus reads its overview for the Aether page.", code: "cryptophys-aether" },
  { term: "Agent kernel", text: "The shared agent runtime the AI Worker can call.", code: "cryptophys-ai-kernel" }
];

// ---------------------------------------------------------------- Decision Pipeline

export const ROOMS: WikiFact[] = [
  { term: "15m War Room", text: "Meets at every 15-minute close. It is the room the War Room page shows live." },
  { term: "1H, 4H and D1 rooms", text: "One room per timeframe, each independent: its agents read that timeframe's own data and never another room's conclusion." },
  { term: "Macro room", text: "Its own analysts on the dollar, rates and the wider market. It gives the narrative; the Macro signal source is computed from data." }
];

export const ROOM_PHASES: WikiStep[] = [
  { id: "opening", label: "Opening claims", text: "Each agent states its reading and a stance from its own evidence." },
  { id: "discussion", label: "Consensus Discussion", text: "The agents answer each other on the room's bus and may change their stance." },
  { id: "conclusion", label: "Moderator's conclusion", text: "The moderator writes the room's stance and bias. A BUY or SELL needs at least one agent holding that stance." }
];

export const COUNCIL: WikiFact[] = [
  { term: "AI Decision Council", text: "One model call per 15-minute close, on the moderator role. It reads every signal source, the strategy agents' plans and the market context, and answers BUY, SELL or WAIT." },
  { term: "Signal sources", text: "Among them the four timeframe rooms, the Macro and Technical composites and the strategy agents' consensus. Each gives a directional score from -1 to +1 and carries a weight." },
  { term: "Context-only cards", text: "Some cards inform the council and never vote. Risk Gates marks which sources count and shows the weights in force." },
  { term: "Not Call for Councils", text: "Call for Councils is a separate session the owner opens. It never decides a bar." }
];

/** The weighted majority rule (the code's quorum): the defaults of intraday mode. */
export const MAJORITY = {
  directionalAt: 0.15,
  decayPerHour: 0.9,
  rule: "A side passes when its vote share is above the share threshold, or when the weighted average score toward it reaches the score threshold and its share is larger than the other side's.",
  shares: "A source is directional when its score is at least 0.15 either way. Long and short vote share are each side's part of the directional weight; the abstention share is the neutral part of all weight.",
  decay: "A source's weight fades with its age: multiplied by 0.9 for each hour since it concluded. A missing or stale source drops out and the rest are renormalised.",
  /** Per trading mode: the share a side must exceed, the score threshold, and the smallest reward-to-risk a plan may have. */
  modes: [
    { mode: "scalp", share: 0.45, score: 0.1, reward: 0 },
    { mode: "intraday", share: 0.5, score: 0.15, reward: 1.5 },
    { mode: "swing", share: 0.6, score: 0.2, reward: 2 },
    { mode: "range", share: 0.5, score: 0.15, reward: 1.5 }
  ],
  note: "These are the code's defaults. The owner's knobs can move a mode's share threshold and reward minimum; Risk Gates shows the values in force."
} as const;

/** The gates before the council is asked, in the order the code checks them. Recorded today: they stamp and do not block. */
export const PRE_COUNCIL_GATES: WikiStep[] = [
  { id: "kill", label: "Kill", text: "The execution control is killed.", mode: "record" },
  { id: "pause", label: "Pause", text: "The execution control is paused.", mode: "record" },
  { id: "blackout", label: "Blackout", text: "A high-impact release is inside its window.", mode: "record" },
  { id: "arm", label: "Strategy arm", text: "While one to three strategies are armed: none of the side's candidate strategies is armed.", mode: "record" },
  { id: "range_mode", label: "Range mode", text: "In range mode: the 1H regime is not ranging, or the side has no range strategy.", mode: "record" },
  { id: "cell_gate", label: "Cell gate", text: "Every candidate of the side is a range strategy and the cell gate takes each of them away.", mode: "record" }
];

/** The guardrails checked for the side the council chose, in the order the code adds them. */
export const GUARDRAILS: WikiStep[] = [
  { id: "market_open", label: "Market open", text: "No entry while the market is closed.", mode: "always" },
  { id: "fresh", label: "Fresh rooms", text: "The 15m and 1H rooms are present and not stale.", mode: "always" },
  { id: "quorum", label: "Weighted majority rule", text: "The side passes the rule above for the trading mode in force.", mode: "always" },
  { id: "no_veto", label: "No veto", text: "No veto of the strategy engine stands against the side.", mode: "always" },
  { id: "levels", label: "Levels", text: "A key-level plan exists: an entry and a stop.", mode: "always" },
  { id: "reward", label: "Reward", text: "The best target pays at least the mode's reward-to-risk minimum. Scalp aims at the nearest key level instead.", mode: "always" },
  { id: "zone_ahead", label: "Zone ahead", text: "The plan does not run into an opposing key zone. Present while its switch checks.", mode: "switch" },
  { id: "smc_zone_ahead", label: "Structure zone ahead", text: "The same check against structure zones. Present only while its switch is on.", mode: "switch" },
  { id: "room", label: "Room to move", text: "Price is not squeezed: the key zones around it are far enough apart, measured in 1H average ranges.", mode: "switch" },
  { id: "room_liquidity", label: "Room against liquidity", text: "The same check with the liquidity lens's levels added.", mode: "switch" }
];

/** What follows the guardrails, in order. The first failure holds the decision. */
export const GATES_AFTER: WikiStep[] = [
  { id: "confidence", label: "Confidence floor", text: "The council's confidence, clamped to at most 0.95, must reach 0.40 (the model confidence threshold; the owner's knob can move it).", mode: "always" },
  { id: "substitute_gate", label: "Substitute gate", text: "Would hold a side whose vote share is below 0.70 while the score toward it is below +0.10. On record: it stamps and does not block.", mode: "record" },
  { id: "strategy_agents", label: "Strategy agents", text: "Holds when the agents' consensus scores at least 0.15 against the side, or when no live agent sees its setup on that side.", mode: "always" },
  { id: "strategy_arm", label: "Strategy arm", text: "While strategies are armed: the plan must come from an armed strategy, and no armed strategy may see its setup on the other side.", mode: "switch" },
  { id: "smc_zone_ahead", label: "Structure zone, chosen plan", text: "Holds the chosen plan when it runs into a structure zone. Acts only while its switch is on.", mode: "switch" },
  { id: "decide_price", label: "Decide-price gate", text: "After the record is built: a limit already past price when the decision is handed out would become WAIT. On record.", mode: "record" }
];

/** The checks when the signal is read for execution, after the decision is stored, in order. */
export const SIGNAL_GATES: WikiStep[] = [
  { id: "control", label: "Kill, pause and blackout", text: "The execution control and the event window, read again at signal time." },
    { id: "range_mode", label: "Range mode", text: "Range strategies only while the 1H regime ranges." },
  { id: "cell_gate", label: "Cell gate", text: "A range strategy trades only with the higher-timeframe trend and in a cell whose evidence passes." },
  { id: "confirm", label: "5m confirmation", text: "A market entry waits for the 5-minute structure to confirm, while that switch is on." },
  { id: "arm", label: "Strategy arm", text: "Read once more, so a disarm stops entries before the next decision." }
];

export const HELD: WikiFact = {
  term: "A held decision",
  text: "Every failure makes the stance WAIT. The record keeps what the council wanted, which stage held it and the failed checks with their detail, so Decision Journal and Risk Gates can show why."
};

/** What one decision record holds (one per 15-minute bar). */
export const DECISION_RECORD: WikiFact[] = [
  { term: "Identity and timing", text: "The bar it decides, when it was decided and the rule versions in force." },
  { term: "Stance, bias and confidence", text: "BUY, SELL or WAIT, the directional bias and the council's confidence." },
  { term: "The council's answer", text: "Its summary, reasons, risks and the sources it weighed, with the model that answered." },
  { term: "Signal sources", text: "Each source's card: its directional score, weight, age and whether it counted." },
  { term: "Weighted vote", text: "The weighted average score, the long and short vote shares and the abstention share." },
  { term: "Guardrails", text: "Every check for the long side and for the short side, passed or failed, with its detail." },
  { term: "Held by", text: "When a rule held the decision: the stage, what the council wanted and the failed checks." },
  { term: "Trade plan", text: "The chosen strategy agent's plan: entry type, stop and targets." },
  { term: "Record-only stamps", text: "What each switch on record would have done." }
];

// ---------------------------------------------------------------- Execution

export const EXECUTION_PARTS: WikiFact[] = [
  { term: "Omega planner", text: "A pure function: the latest decision, the open positions and orders, and the owner's settings in; a list of intents out. It runs only when the bridge syncs." },
  { term: "Execution bridge", text: "A small daemon beside the owner's terminal. It syncs with Omega every few seconds, writes the intents for the EA and reads back the results." },
  { term: "Executor EA", text: "Runs inside the terminal. It executes each intent id once and reports what happened. It holds no strategy of its own." },
  { term: "Position Manager", text: "Reviews each open position every five minutes. It may only close, move a stop in the position's favour, or move the target out to the second target. It never adds, reverses or opens." },
  { term: "Sizing", text: "Omega sizes each order from the owner's risk settings and the plan's stop distance." }
];

/** The intent kinds the planner can emit. */
export const INTENT_KINDS: WikiFact[] = [
  { term: "open", text: "Open a position at market." },
  { term: "place_limit", text: "Place a limit order at the plan's entry." },
  { term: "modify_order", text: "Move a pending limit order." },
  { term: "delete_order", text: "Remove a pending limit order." },
  { term: "modify_sl", text: "Move a position's stop." },
  { term: "modify_tp", text: "Move a position's target." },
  { term: "modify_sltp", text: "Move both." },
  { term: "partial_close", text: "Close part of a position." },
  { term: "close", text: "Close one position." },
  { term: "close_all", text: "Close every position." }
];

export const INTENT_LIFE: WikiStep[] = [
  { id: "pending", label: "pending", text: "Planned and waiting for the next bridge sync." },
  { id: "sent", label: "sent", text: "Handed to the bridge." },
  { id: "done", label: "done or failed", text: "The EA reported the result." },
  { id: "expired", label: "expired", text: "No report within two minutes. It is never retried under the same id." }
];

/** The execution control's three modes, as the code names them. */
export const CONTROL_MODES: WikiFact[] = [
  { term: "active", text: "Signals flow and the planner may open." },
  { term: "paused", text: "No new entry; pending orders are removed. Open positions keep their stops and targets." },
  { term: "killed", text: "Positions are closed and nothing opens until the owner sets it back." }
];

export const SAFEGUARDS: WikiFact[] = [
  { term: "Kill switch", text: "On the Omega page. It needs a reason and the typed word KILL, from a signed-in person, never a service token." },
  { term: "Live arm", text: "Trading a real account needs the owner's arm, confirmed with the typed word LIVE. Disarmed, Omega plans nothing new and removes its pending orders." },
  { term: "Strategy arm", text: "The owner arms up to three strategies; while any is armed only those may trade. With none armed every live strategy may, and each entry is the one best plan. A disarm stops entries at the next signal read." },
  { term: "Blackout", text: "No entry in the window around a high-impact release." },
  { term: "Audit", text: "Every control change is written to the database with its time, the previous and new mode and the reason." }
];

// ---------------------------------------------------------------- Switches

/** The three values of a switch. */
export const SWITCH_STATES: { value: string; tone: "off" | "shadow" | "ok"; text: string }[] = [
  { value: "off", tone: "off", text: "The rule does not run." },
  { value: "record", tone: "shadow", text: "The rule runs and stamps what it would have done. Behaviour is unchanged, so its effect can be measured first." },
  { value: "on", tone: "ok", text: "The rule acts." }
];

/** Where a switch's value comes from, strongest first. */
export const SWITCH_SOURCES: WikiStep[] = [
  { id: "override", label: "Owner override", text: "Set on Master Switch and kept until the owner clears it." },
  { id: "config", label: "Deployed configuration", text: "The value the current deploy ships." },
  { id: "default", label: "Code default", text: "What the code falls back to. A new rule usually starts off." }
];

/** The switch families, as the registry groups them (FEATURE_SWITCH_GROUPS). */
export const SWITCH_FAMILIES: { id: string; label: string; text: string }[] = [
  { id: "zones", label: "Demand and supply zones", text: "The key zones: how they are found, ranked and used as obstacles or targets." },
  { id: "plans", label: "Plans, entries and targets", text: "How a plan's entry, stop and targets are built, and the limit-entry rules." },
  { id: "agents", label: "Strategy agents and councils", text: "The strategy agents, the arm, the council's gates and its confidence rules." },
  { id: "modes", label: "Trading-mode evidence", text: "Scalp, intraday, swing and range: the evidence each mode is judged by." },
  { id: "lens", label: "Liquidity lens and calendar", text: "The liquidity readings and the economic calendar's part in the decision." },
  { id: "knowledge", label: "Knowledge and shadow arms", text: "What the agents may cite, and the shadow versions measured beside the live ones." },
  { id: "omega", label: "Omega engine (owner settings)", text: "Execution rules that are the owner's own settings." }
];

export const SWITCH_RULES: WikiFact[] = [
  { term: "One place to change them", text: "The owner changes a switch on Master Switch. Nothing on the Wiki changes anything." },
  { term: "Record first", text: "A new rule ships off or on record. It goes on only after its recorded effect has been reviewed." },
  { term: "Every change is kept", text: "An override stores its value, the role that set it and when. Master Switch shows each override until it is cleared." },
  { term: "Other words", text: "A few switches use their own values, such as live and shadow or a list of rules. Master Switch shows each switch's choices." },
  { term: "Not every control is a switch", text: "The kill switch, the live arm and the strategy arms are execution controls. They live on the Omega page and Strategy Agents." }
];

// ---------------------------------------------------------------- Glossary (the fixed terms)

export const TERMS: WikiFact[] = [
  // Athena (owner 2026-12-17; RFC #1064): the cloud record of Nexus Local, its rule, its locks and its record stage.
  { term: "Athena", text: "The cloud record of Nexus Local: a four-trend reading taken at each closed 15m bar from 07:00 to 20:00 UTC, with a paper plan resolved in R beside Omega. Record only: no order is sent and no decision reads it. Its three pages are owner only.", code: "ATHENA_MODE" },
  { term: "Four-trend rule", text: "Athena's entry rule. Each of the D1, 4H, 1H and 15m trend readings is (close minus the mean of the last 20 closes) divided by twice the 14-bar ATR, clamped to -1..+1. The rule holds when all four are at least 0.15 on the side its seven fixed cards vote for." },
  { term: "Lock ladder", text: "How a paper position's stop follows it: at +0.13R the stop moves to +0.02R, at +0.33R to +0.13R, at +0.67R to +0.42R. A stop is never widened. The stop is 1R and the target 1R; a position also ends after 72 hours or on an opposite plan." },
  { term: "Record stage", text: "Athena's first stage: it records for at least 8 trading weeks and 100 resolved paper trades. Then E with its lower bound above 0, a profit factor of at least 1.3 and a drawdown within 8R for 1 position are read before the owner decides anything else." },
  { term: "ATR", text: "Average True Range: the average size of a bar over a lookback, used as the unit for distances." },
  { term: "Bias", text: "The direction a room or the council favours: bullish, bearish or neutral. A bias alone is not an entry." },
  { term: "Blackout", text: "The window around a high-impact release in which no entry is made." },
  { term: "BOS and CHoCH", text: "Break of structure and change of character: a break of the last swing with the trend, and the first break against it." },
  { term: "Camarilla levels", text: "Intraday support and resistance levels computed from the previous period's high, low and close." },
  { term: "CPR", text: "Central Pivot Range: the pivot and the two levels around it, from the previous period's high, low and close." },
  { term: "Efficiency Ratio", text: "Net price change divided by the sum of the bar-to-bar changes. Near 1 is a clean trend, near 0 is noise." },
  { term: "EA", text: "Expert Advisor: the program inside the owner's terminal that carries out the intents." },
  { term: "FVG", text: "Fair value gap: a three-bar pattern that leaves a price range one side never traded back through." },
  { term: "HUD snapshot", text: "One engine's readings for one closed bar of one timeframe, as the agents receive them." },
  { term: "Hurst exponent", text: "A measure of persistence: above 0.5 a series tends to trend, below 0.5 to revert." },
  { term: "Intent", text: "One instruction from Omega to the terminal, with an id that runs once." },
  { term: "Key zone", text: "A price area the plans treat as an obstacle or a target." },
  { term: "POC", text: "Point of control: the price with the most traded volume in a volume profile." },
  { term: "R", text: "Risk unit: the distance from entry to stop. A target at 2R pays twice what the stop risks." },
  { term: "Regime", text: "Whether the market is trending, ranging or disorderly, read from direction, efficiency and persistence." },
  { term: "RVOL", text: "Relative volume: a bar's volume divided by its recent average." },
  { term: "Shadow", text: "Measured beside the live version on every bar, and never acted on." },
  { term: "Stale", text: "Older than the source allows. A stale source drops out of the vote." },
  { term: "Value area", text: "The price range around the POC that holds most of a profile's volume." },
  { term: "Volume-pivot zone", text: "A zone drawn from a candle with a volume pivot. Not the same thing as the key zones of the Supply & Demand page." },
  { term: "z-score", text: "How many standard deviations a value sits from its mean." }
];
