import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { MANIFESTS, HUD_MANIFESTS, MANIFEST_FAMILIES, manifestOf, formerNameOf, agentAliases, VOLUME_PIVOT_ZONES } from "../src/indicator-manifests.mjs";
import { wikiMetrics, WIKI_METRICS_VERSION, METRIC_GLOSSARY } from "../src/metric-glossary.mjs";
import { matchRebuts } from "../src/rebut-names.mjs";
import { sameAgent, normalizeRebuts, agentName } from "../src/war-room.mjs";
import { readFileSync } from "node:fs";
import { HUD_IDS, HUD_NAMES } from "../src/hud-reading.mjs";
import { AGENT_FAMILIES } from "../src/reputation.mjs";
import { TF_DESKS } from "../src/timeframe-threads.mjs";
import { DESK_AGENTS } from "../src/war-room.mjs";
import { registryEntry, lifecycleOf } from "../src/indicator-registry.mjs";
import { ENGINE_FAMILIES } from "../src/shadow-versions.mjs";

test("P2: one manifest per agent; the HUD roster and the agent families are generated from them", () => {
  const ids = MANIFESTS.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length, "unique ids");
  assert.deepEqual(HUD_IDS, HUD_MANIFESTS.map((x) => x.id));
  assert.equal(HUD_IDS.length, 16, "14 HUD sections + the P6 indicator agents");
  assert.deepEqual(HUD_IDS.slice(-2), ["supertrend", "order_blocks"]);
  // MN1 (owner 2026-12-15): the display name is in standard terms, the Pine HUD name is kept as `formerly`.
  assert.equal(HUD_NAMES.kinetic_engine, "Trend Slope & Dispersion");
  assert.equal(manifestOf("kinetic_engine").formerly, "Kinetic Engine (TVA)");
  assert.equal(AGENT_FAMILIES, MANIFEST_FAMILIES);
  // Every room agent of the code has a manifest.
  for (const id of [...Object.keys(TF_DESKS), ...Object.keys(DESK_AGENTS), "moderator"]) assert.ok(manifestOf(id), id);
  for (const x of MANIFESTS) {
    assert.ok(["engine", "library", "hud", "indicator", "desk", "moderator"].includes(x.kind), x.id);
    assert.ok(["pine_ssot", "pine_candidate", "builtin", "none"].includes(x.reference), x.id);
    if (x.source?.pine) assert.ok(existsSync(new URL("../" + x.source.pine, import.meta.url)), x.source.pine);
    // A shadow family runs its control even when it has no candidate (prophet_r38 after the P5 review).
    if (x.shadow_family) assert.ok(x.shadow_family in ENGINE_FAMILIES, x.shadow_family);
  }
  assert.equal(manifestOf("grid_bot_protocol").computed, true, "ported 2026-11-07");
  assert.equal(manifestOf("supertrend").reference, "builtin");
});

test("the registry: lifecycle from the H1 parity identity; parity, scorecards, stuck states and shadow versions per agent", () => {
  const rows = [
    { engine: "prophet", status: "approved", consecutive_matches: 30 }, { engine: "prophet_m15", status: "approved", consecutive_matches: 40 },
    { engine: "prophet_h4", status: "candidate", consecutive_matches: 3 }, { engine: "prophet_hud", status: "candidate", consecutive_matches: 0 },
    { engine: "gmi", status: "revoked", consecutive_matches: 0 }
  ];
  const cards = [
    { subject: "indicator:prophet_r38", timeframe: "60", n: 40, directional: { hit_rate: 0.55 }, wait: { accuracy: 0.6 }, brier: 0.2 },
    { subject: "agent:fabio_amt", timeframe: "15", n: 30, directional: { hit: 12, miss: 8, neutral: 2 }, wait: { hit: 6, missed_opportunity: 2 }, brier: 0.21 }
  ];
  const stuck = [{ field: "prophet_r38.t_enc", status: "open", candles: 9, price_range: 40, atr: 10 }, { field: "gmi_v12_70.gate", status: "closed" }];
  const r38 = registryEntry(manifestOf("prophet_r38"), { registryRows: rows, cards, stuck });
  assert.equal(r38.lifecycle, "active");
  assert.deepEqual(r38.parity.map((p) => [p.engine, p.chart, p.status]), [["prophet", "H1", "approved"], ["prophet_m15", "M15", "approved"], ["prophet_h4", "H4", "candidate"]]);
  assert.deepEqual(r38.hud_parity.map((p) => p.engine), ["prophet_hud"], "prophet_hud is its own identity, not a scope of prophet");
  assert.equal(r38.scorecards.indicator[0].hit_rate, 0.55);
  assert.equal(r38.stuck_states.length, 1);
  assert.deepEqual(r38.shadow_versions, [], "prophet_r38@latch8 was stopped at the P5 review");
  assert.deepEqual(registryEntry(manifestOf("prophet_r37")).shadow_versions.map((v) => v.id), ["prophet_r37@latch8"]);
  const gmi = registryEntry(manifestOf("gmi_v12_70"), { registryRows: rows, cards, stuck });
  assert.equal(gmi.lifecycle, "candidate", "a revoked H1 identity is a candidate again");
  assert.equal(gmi.stuck_states.length, 0, "a closed stuck state is not shown");
  const fabio = registryEntry(manifestOf("fabio_amt"), { registryRows: rows, cards, stuck });
  assert.deepEqual(fabio.scorecards.agent.map((a) => [a.room, a.decisive]), [["M15", 28], ["H1", 0]]);
  assert.equal(registryEntry({ ...manifestOf("grid_bot_protocol"), computed: false }, {}).lifecycle, "not_computed");
  assert.equal(lifecycleOf(manifestOf("risk"), []), "active");
  assert.equal(manifestOf("htf").dismantled?.on, "2026-11-09");
  assert.deepEqual(manifestOf("htf").rooms, []);
  assert.equal(lifecycleOf(manifestOf("htf"), []), "dismantled");
  assert.equal(lifecycleOf(manifestOf("r37_funnel"), []), "dismantled");
  assert.equal(lifecycleOf(manifestOf("grid_bot_protocol"), []), "dismantled");
});

// MN1 (owner 2026-12-15, docs/METRIC_NAMING.md section 1: "Setuju semua usulan", "Lapisan tampilan").
const RENAMED = {
  prophet: ["Prophet", "Momentum & Divergence (Composite Stochastic)"],
  // Owner 2026-12-15: no name with a word the public filter refuses ("Entry"), so "Setup Readiness".
  trade_management: ["Trade Management", "Confluence & Setup Readiness"],
  r37_funnel: ["R37 Funnel", "Signal Confirmation Gate"],
  // Owner 2026-12-15: "Volume-Pivot Zones", not "Supply/Demand Zones" (Nexus has a "Supply & Demand" page for another source).
  order_blocks: ["Order Blocks", "Volume-Pivot Zones"],
  supertrend: ["Supertrend", "Supertrend (ATR 10, x3)"],
  interstellar_eyes: ["The Interstellar Eyes", "Camarilla Levels (Multi-Timeframe)"],
  kinetic_engine: ["Kinetic Engine (TVA)", "Trend Slope & Dispersion"],
  fabio_amt: ["Fabio AMT Sensors", "Volume Profile (POC / Value Area)"],
  chronos_matrix: ["Chronos Matrix", "Sessions & Central Pivot Range"],
  aegis_footprint: ["Aegis Footprint Matrix", "Volume Delta & Volume-Pivot Zones"],
  tactical_muscles: ["Tactical Muscles", "Momentum Percentile (PPO Rank)"],
  macro_aether: ["Macro & Aether Sensors", "Multi-Timeframe Statistics & Cross-Asset Monitor"],
  gabfx_price_action: ["GABFX Price Action", "Quasimodo & S/R Flip Levels"],
  playbook_execution: ["Playbook Execution", "Signal Layers (Regime / Structure / Delta / Exhaustion)"],
  decision_matrix: ["Decision Matrix", "Composite Signal & Confluence Filter"],
  grid_bot_protocol: ["Grid Bot Protocol", "Grid Suitability Index"],
  mizan: ["CryptophysMizanLib", "Shared Indicator Library"]
};

test("MN1-1 the display names are the spec's, each with its former name; ids, kinds, rooms, families and identities are unchanged", () => {
  for (const [id, [formerly, name]] of Object.entries(RENAMED)) {
    const x = manifestOf(id);
    assert.deepEqual([x.name, x.formerly, formerNameOf(id)], [name, formerly, formerly], id);
  }
  // The zone name is one constant, and no display name says "supply" or "demand".
  assert.equal(VOLUME_PIVOT_ZONES, "Volume-Pivot Zones");
  for (const x of MANIFESTS) assert.doesNotMatch(x.name, /supply|demand/i, x.id);
  // Every other manifest keeps its name and has no former one.
  for (const x of MANIFESTS) if (!RENAMED[x.id]) assert.equal(x.formerly, null, x.id);
  assert.deepEqual(MANIFESTS.filter((x) => !RENAMED[x.id]).map((x) => x.id), ["prophet_r38", "prophet_r37", "gmi_v12_70", "m15", "h1", "h4", "d1", "htf", "news", "technical", "risk", "projection", "moderator"]);
  // The stored keys did not move: the same ids in the same order, the same families, rooms and identities.
  assert.deepEqual(HUD_IDS, ["r37_funnel", "prophet", "trade_management", "interstellar_eyes", "kinetic_engine", "fabio_amt", "chronos_matrix", "aegis_footprint", "tactical_muscles", "macro_aether", "gabfx_price_action", "playbook_execution", "decision_matrix", "grid_bot_protocol", "supertrend", "order_blocks"]);
  assert.deepEqual([MANIFEST_FAMILIES.prophet, MANIFEST_FAMILIES.fabio_amt, MANIFEST_FAMILIES.aegis_footprint, MANIFEST_FAMILIES.order_blocks, MANIFEST_FAMILIES.kinetic_engine], ["structure", "volume", "order flow", "order flow", "trend"]);
  assert.deepEqual([manifestOf("prophet").hud_identity, manifestOf("mizan").identity, manifestOf("supertrend").scored], ["prophet_hud", "mizan", ["indicator:supertrend"]]);
  assert.deepEqual(MANIFESTS.filter((x) => x.dismantled).map((x) => x.id), ["r37_funnel", "gabfx_price_action", "playbook_execution", "grid_bot_protocol", "htf", "projection"]);
  // The frozen Pine sources and the hash-pinned ports are not part of a display rename.
  const diffable = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  assert.match(diffable("pinescript/ssot/The-Prophet-v7.02-R38.txt"), /Prophet/);
});

test("MN1-2 an old name still resolves to its id: a model's answer, a rebuttal target, a stored message", () => {
  assert.deepEqual(agentAliases("kinetic_engine"), ["Kinetic Engine (TVA)", "Kinetic Engine"]);
  assert.deepEqual(agentAliases("fabio_amt"), ["Volume Profile", "Fabio AMT Sensors"]);
  assert.deepEqual(agentAliases("interstellar_eyes"), ["Camarilla Levels", "The Interstellar Eyes"]);
  assert.deepEqual(agentAliases("moderator"), []);
  assert.deepEqual(agentAliases("nope"), []);
  // The agent's own field: its id, its new name (with or without the parenthetical) or its former name.
  for (const given of ["fabio_amt", "Volume Profile (POC / Value Area)", "volume profile", "Fabio AMT Sensors", "fabio-amt-sensors"]) assert.equal(sameAgent(given, "fabio_amt"), true, given);
  assert.equal(sameAgent("Chronos Matrix", "fabio_amt"), false);
  assert.equal(sameAgent("the interstellar eyes", "interstellar_eyes") || sameAgent("The Interstellar Eyes", "interstellar_eyes"), true);
  // Rebuttal targets (production 2026-11-09: "aegis_footprint_matrix", "macro_aether_sensors", "the kinetic_engine").
  const bus = ["aegis_footprint", "macro_aether", "kinetic_engine", "fabio_amt", "risk"];
  assert.deepEqual(normalizeRebuts(["aegis_footprint_matrix", "macro_aether_sensors", "the kinetic_engine", "The Kinetic Engine (TVA)", "Volume Profile", "Trend Slope & Dispersion", "Risk Manager", "nobody"], bus),
    ["aegis_footprint", "macro_aether", "kinetic_engine", "kinetic_engine", "fabio_amt", "kinetic_engine", "risk", "nobody"]);
  // An id or a display name wins over another agent's alias.
  assert.deepEqual(matchRebuts(["b"], ["a", "b"], (id) => id.toUpperCase(), (id) => (id === "a" ? ["b"] : [])), ["b"]);
  assert.deepEqual(matchRebuts(["old a"], ["a", "b"], (id) => id, (id) => (id === "a" ? ["Old A"] : [])), ["a"]);
  // A stored message is read by its id, so it shows the new name whatever name its body carried.
  assert.equal(agentName("chronos_matrix"), "Sessions & Central Pivot Range");
});

test("MN1-3 GET /api/wiki/metrics: every manifest with its metrics and the council vocabulary; static, no price or account data", () => {
  const w = wikiMetrics();
  assert.deepEqual(Object.keys(w), ["version", "glossary_version", "agents", "vocabulary"]);
  assert.equal(w.version, WIKI_METRICS_VERSION);
  assert.deepEqual(w.agents.map((a) => a.id), MANIFESTS.map((x) => x.id));
  for (const a of w.agents) {
    assert.deepEqual(Object.keys(a), ["id", "name", "formerly", "kind", "family", "rooms", "dismantled", "source", "metrics"], a.id);
    assert.equal(a.name, manifestOf(a.id).name);
    assert.ok(a.dismantled === null || (typeof a.dismantled.on === "string" && typeof a.dismantled.why === "string"), a.id);
    assert.equal(a.metrics.length, (METRIC_GLOSSARY[a.id] ?? []).length, a.id);
    for (const m of a.metrics) assert.deepEqual(Object.keys(m), ["field", "fields", "label", "computes", "formerly", "source"]);
  }
  const fabio = w.agents.find((a) => a.id === "fabio_amt");
  assert.deepEqual([fabio.name, fabio.formerly, fabio.kind, fabio.family, fabio.rooms, fabio.dismantled], ["Volume Profile (POC / Value Area)", "Fabio AMT Sensors", "hud", "volume", ["M15", "H1", "H4", "D1"], null]);
  assert.deepEqual(fabio.metrics.map((m) => m.label), ["Volume profile: POC / value area high / low", "Close of the last closed bar", "Volume-delta state"]);
  assert.equal(w.agents.find((a) => a.id === "r37_funnel").dismantled.on, "2026-11-11");
  // The Wiki is English only: the route gives the English reason; the manifest keeps the owner's words as the record.
  assert.deepEqual(w.agents.filter((a) => a.dismantled).map((a) => [a.id, a.dismantled.why]), [
    ["r37_funnel", "Dismantled by the owner on 2026-11-11: neutral in 87 to 97 percent of about 190 War Room openings on the 15m chart, never a BUY or SELL."],
    ["gabfx_price_action", "Dismantled by the owner on 2026-11-11: neutral in 87 to 97 percent of about 190 War Room openings on the 15m chart, never a BUY or SELL."],
    ["playbook_execution", "Dismantled by the owner on 2026-11-11: neutral in 87 to 97 percent of about 190 War Room openings on the 15m chart, never a BUY or SELL."],
    ["grid_bot_protocol", "Dismantled by the owner on 2026-11-11: neutral in 87 to 97 percent of about 190 War Room openings on the 15m chart, never a BUY or SELL."],
    ["htf", "retired when M15, H1, H4 and D1 became independent rooms; kept only to name stored messages"],
    ["projection", "Removed from every room by the owner on 2026-12-14; kept only to name stored messages and scores."]
  ]);
  assert.match(manifestOf("r37_funnel").dismantled.why, /^owner: dismantle sekarang/, "the record keeps the owner's words");
  assert.match(manifestOf("projection").dismantled.why, /setuju, hapus projection/);
  assert.doesNotMatch(JSON.stringify(w), /sekarang|setuju|hapus|dismantle sekarang/i, "no Indonesian in the Wiki payload");
  assert.deepEqual(w.agents.find((a) => a.id === "moderator").metrics, []);
  assert.equal(w.vocabulary.length, 7);
  // A copy: the caller cannot change the glossary through it.
  fabio.metrics[0].fields.push("x"); fabio.rooms.push("W1");
  assert.deepEqual(wikiMetrics().agents.find((a) => a.id === "fabio_amt").metrics[0].fields, ["poc", "vah", "val"]);
  const text = JSON.stringify(w);
  assert.doesNotMatch(text, /\b\d{4}\.\d{2}\b/, "no price-like number");
  assert.doesNotMatch(text, /@|\b(account|balance|equity)\b/i);
  // The route is a plain read of this payload.
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /if \(url\.pathname === "\/api\/wiki\/metrics"\) \{[\s\S]{0,400}return dashboardJson\(\{ status: "ok", \.\.\.wikiMetrics\(\) \}\);/);
});

// Owner 2026-12-15 ("Keduanya ikut sekarang"): the platform's kernel agents show the same names.
test("MN1-4 organism.json: each platform HUD agent's display_name is its manifest's name; ids and capabilities unchanged", async () => {
  const { HUD_PLATFORM_IDS } = await import("../src/platform-reports.mjs");
  const dna = JSON.parse(readFileSync(new URL("../organism.json", import.meta.url), "utf8"));
  const agents = dna.organs.flatMap((o) => o.agents ?? []);
  const byId = new Map(agents.map((a) => [a.id, a]));
  assert.equal(Object.keys(HUD_PLATFORM_IDS).length, 10);
  for (const [id, platformId] of Object.entries(HUD_PLATFORM_IDS)) {
    const a = byId.get(platformId);
    assert.ok(a, platformId);
    assert.equal(a.display_name, manifestOf(id).name, `${platformId} follows ${id}`);
    assert.deepEqual(a.capabilities, ["signals.observe", "reports.publish", "memory.recall", "memory.remember"], platformId);
    assert.deepEqual([a.tier_max, a.voter], [1, false], platformId);
  }
  // The platform ids are the ones registered before the rename.
  assert.deepEqual(Object.values(HUD_PLATFORM_IDS), ["hud-prophet", "hud-trade-management", "hud-interstellar-eyes", "hud-kinetic-engine-tva", "hud-fabio-amt-sensors", "hud-chronos-matrix", "hud-aegis-footprint-matrix", "hud-tactical-muscles", "hud-macro-aether-sensors", "hud-decision-matrix"]);
  // The Mizan witness's agent keeps its name: its label is part of the council's evidence, which this change does not touch.
  assert.equal(byId.get("hud-mizan-oracle").display_name, "Mizan Oracle");
});
