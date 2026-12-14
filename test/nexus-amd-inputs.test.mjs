// #755 (the Nexus part, the orchestrator 2026-12-02): the AMD panel shows /api/amd's real `inputs` in place of its static
// "bars · corrob" chip, and the 1.5R shadow variant amd_distribution_15r (#751, owner 2026-12-01) next to the base agent.
// UI only. Fixtures: test/support/nexus-amd-inputs-seed.mjs over the real readAmdView; the corroboration as signed numbers
// (CTA's AMD3, #762, not served yet) is derived from the seeded booleans (render-entry.tsx AMD3_SIGNED).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FILES, seedAll } from "./support/nexus-amd-inputs-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const F = Object.fromEntries(Object.entries(FILES).map(([f, k]) => [k, JSON.parse(read(`test/fixtures/nexus-amd-inputs/${f}`))]));
const OLD = JSON.parse(read("test/fixtures/nexus-intel/amd.json"));
const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";

let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: {
      contents: [
        'export { AmdView, AmdInputs, VariantBlock } from "./src/pages/Amd";',
        'export { AMD_HTF_INPUTS_PASSED, AMD_HTF_NOT_COMPUTED_HINT, AMD_INPUTS_HINT, AMD_VARIANT_15R, AMD_VARIANT_HINT, CORROBORATION_LABELS, HTF_BIAS_WORDS, amdVariantOf, corroborationOf, corroborationValue, htfBiasOf, price } from "./src/lib/intel";',
        'export { render, VIEWS, AMD_INPUTS_VIEWS, AMD3_SIGNED, AMD_NO_VARIANT, merged } from "./scripts/render-entry";'
      ].join("\n"),
      resolveDir: UI, loader: "tsx"
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const clean = (h) => assert.doesNotMatch(h, /\bNaN\b|\bundefined\b|\[object Object\]/);
const attr = (t) => t.replace(/&/g, "&amp;").replace(/'/g, "&#x27;");
/** Every price on screen in the page's one format ("4,049.85"). */
const prices = (h) => new Set([...text(h).matchAll(/\b\d{1,3}(?:,\d{3})+\.\d{2}\b/g)].map((m) => m[0]));
const page = (u, d) => u.render(({ d }) => u.AmdView({ d }), d);
const chips = (u, inputs, passed) => u.render(() => u.AmdInputs({ inputs, passed }), null);

test("AMDIN-1 the fixtures are the seed's answers over the real readAmdView, byte for byte; the fields the panel keys on", async () => {
  const log = console.log; console.log = () => {};
  let seed;
  try { seed = await seedAll(); } finally { console.log = log; }
  for (const [file, key] of Object.entries(FILES)) assert.deepEqual(F[key], JSON.parse(JSON.stringify(seed[key])), `${file}: regenerate with \`node test/support/nexus-amd-inputs-seed.mjs --write\``);
  // The server's fields (src/amd-view.mjs): `inputs` from amdInputsOf, `variants` keyed by agent id with plans and record.
  const view = read("src/amd-view.mjs");
  assert.match(view, /inputs: \{ htf_bias: inputs\.htfBias, corroboration: inputs\.corroboration \}/);
  assert.match(view, /export const AMD_VARIANT_AGENTS = Object\.freeze\(\["amd_distribution_15r"\]\);/);
  assert.match(view, /plans: \{ long: planOf\(record, "long", id\), short: planOf\(record, "short", id\) \},\s*record: recordOf\(/);
  assert.match(view, /setups: a\?\.setups \?\? 0,\s*mean_r: [^\n]+,\s*fill_rate: [^\n]+,\s*target_rate: /);
  assert.match(read("src/amd-inputs.mjs"), /const htfBias = dir > 0 \? "BULLISH" : dir < 0 \? "BEARISH" : "NEUTRAL";/);
  assert.match(read("src/amd-inputs.mjs"), /return \{ htfBias, corroboration: \{ lens_b_sweep, gmi_absorption \} \};/);
  // What the cases rest on.
  assert.deepEqual(F.booleans.inputs, { htf_bias: "BULLISH", corroboration: { lens_b_sweep: 1, gmi_absorption: 0 } });
  assert.deepEqual(F.zero.inputs, { htf_bias: "NEUTRAL", corroboration: { lens_b_sweep: 0, gmi_absorption: -1 } });
  const v = F.booleans.variants.amd_distribution_15r;
  assert.deepEqual(Object.keys(F.booleans.variants), ["amd_distribution_15r"]);
  assert.deepEqual([v.plans.long.entry, v.plans.long.stop, v.plans.long.tp1, v.plans.long.tp2, v.plans.long.rrr, v.plans.short], [4049.85, 4044.7, 4058, 4065.3, 1.58, null]);
  assert.deepEqual(v.record, { setups: 5, mean_r: 0.92, fill_rate: 0.8, target_rate: 0.75 });
  assert.ok(F.booleans.analysis.distribution.draw_target - v.plans.long.entry >= 1.5 * (v.plans.long.entry - v.plans.long.stop), "the draw target is at least 1.5R away");
  assert.deepEqual(F.zero.variants.amd_distribution_15r, { plans: { long: null, short: null }, record: { setups: 0, mean_r: null, fill_rate: null, target_rate: null } });
  assert.ok(F.zero.plans.long, "the base agent still plans: the draw target is under 1.5R");
});

test("AMDIN-2 the corroboration chip: booleans (on / off), signed numbers (bullish / bearish / none), anything else \"—\", key by key and null-safe", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual([true, false].map(u.corroborationValue), [{ word: "on", tone: "ok" }, { word: "off", tone: "off" }]);
  assert.deepEqual([1, 0.4, -1, -0.2, 0].map(u.corroborationValue), [
    { word: "▲ BULLISH", tone: "bull" }, { word: "▲ BULLISH", tone: "bull" }, { word: "▼ BEARISH", tone: "bear" }, { word: "▼ BEARISH", tone: "bear" }, { word: "none", tone: "off" }
  ]);
  for (const x of [null, undefined, "true", "1", {}, [], NaN, Infinity]) assert.deepEqual(u.corroborationValue(x), { word: "—", tone: "plain" }, String(x));
  // Key by key, the known ones first in amdInputsOf's order, any other key by name with no label (its raw name in mono).
  assert.deepEqual(u.corroborationOf({ prophet_trap: 1, gmi_absorption: -1, lens_b_sweep: true, aa: null }).map((c) => [c.key, c.label, c.word]),
    [["lens_b_sweep", "Lens B sweep", "on"], ["gmi_absorption", "GMI absorption", "▼ BEARISH"], ["aa", null, "—"], ["prophet_trap", null, "▲ BULLISH"]]);
  for (const x of [null, undefined, {}, [], "x", 3]) assert.deepEqual(u.corroborationOf(x), [], JSON.stringify(x));
  // Booleans (a server before AMD3, #762; the panel still reads them).
  const hb = chips(u, { ...F.booleans.inputs, corroboration: { lens_b_sweep: true, gmi_absorption: false } });
  clean(hb);
  assert.ok(hb.includes('<span data-input="lens_b_sweep"><span class="chip border-ok-fill/30 bg-ok-fill/10 text-ok">Lens B sweep · on</span></span>'));
  assert.ok(hb.includes('<span data-input="gmi_absorption"><span class="chip border-off-fill/30 bg-off-fill/8 text-off">GMI absorption · off</span></span>'));
  // Signed numbers (AMD3, #762): the seeded answer itself (a sell-side sweep +1, no footprint 0), then 0 and a negative.
  const hseed = chips(u, F.booleans.inputs);
  clean(hseed);
  assert.ok(hseed.includes('<span data-input="lens_b_sweep"><span class="chip border-bull-fill/30 bg-bull-fill/10 text-bull">Lens B sweep · ▲ BULLISH</span></span>'));
  assert.ok(hseed.includes('text-off">GMI absorption · none</span>'));
  assert.deepEqual(u.AMD3_SIGNED, { ...F.booleans, inputs: { ...F.booleans.inputs, corroboration: { lens_b_sweep: 0, gmi_absorption: -1 } } });
  const hs = chips(u, u.AMD3_SIGNED.inputs);
  clean(hs);
  assert.ok(hs.includes('text-off">Lens B sweep · none</span>'));
  assert.ok(hs.includes('text-bear">GMI absorption · ▼ BEARISH</span>'));
  assert.ok(chips(u, { ...F.booleans.inputs, corroboration: { lens_b_sweep: 1, gmi_absorption: 0 } }).includes('text-bull">Lens B sweep · ▲ BULLISH</span>'));
  // A key the UI does not know: its raw name in mono. A value of neither shape: "—".
  const hu = chips(u, { htf_bias: "BULLISH", corroboration: { prophet_trap: true, lens_b_sweep: "yes" } });
  assert.ok(hu.includes('<span class="mono">prophet_trap</span> · on'));
  assert.ok(hu.includes('text-fg-2">Lens B sweep · —</span>'));
  // No inputs at all (a server before #745, null, junk): "—" and no throw.
  for (const inputs of [null, undefined, {}, { corroboration: null }, "x", []]) {
    const h = chips(u, inputs);
    clean(h);
    assert.match(text(h), /^HTF bias — Corroboration — i$/, JSON.stringify(inputs));
  }
  // One ⓘ: what corroboration means; record and shadow only; the HTF bias out of any decision-bearing score.
  assert.equal((hb.match(/role="note"/g) ?? []).length, 1);
  assert.ok(hb.includes(`title="${attr(u.AMD_INPUTS_HINT)}"`));
  assert.match(u.AMD_INPUTS_HINT, /Corroboration: a fresh reclaimed sweep in lens B's state, and absorption, a squeeze or a wall/);
  assert.match(u.AMD_INPUTS_HINT, /record and shadow only, and the HTF bias stays out of any decision-bearing score/);
});

test("AMDIN-3 htf_bias in the page's direction words: bullish green ▲, bearish red ▼, neutral amber; anything else \"—\"", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(["BULLISH", "BEARISH", "NEUTRAL"].map(u.htfBiasOf), [{ label: "▲ BULLISH", tone: "bull" }, { label: "▼ BEARISH", tone: "bear" }, { label: "· NEUTRAL", tone: "neutral" }]);
  for (const x of [null, undefined, "", "LONG", "bullish", 1, -1, "constructor", "toString", {}]) assert.deepEqual(u.htfBiasOf(x), { label: "—", tone: "plain" }, String(x));
  const tone = { BULLISH: "border-bull-fill/30 bg-bull-fill/10 text-bull", BEARISH: "border-bear-fill/30 bg-bear-fill/10 text-bear", NEUTRAL: "border-neutral-fill/30 bg-neutral-fill/10 text-neutral" };
  for (const [bias, cls] of Object.entries(tone)) {
    const h = chips(u, { htf_bias: bias, corroboration: { lens_b_sweep: false, gmi_absorption: false } });
    assert.ok(h.includes(`<span data-input="htf_bias"><span class="chip ${cls}">HTF bias ${u.HTF_BIAS_WORDS[bias].label}</span></span>`), bias);
  }
  // The seed's answers, on the page (signed since AMD3): BULLISH with lens B's sell-side sweep; NEUTRAL with a sell wall.
  const hb = page(u, F.booleans), hz = page(u, F.zero);
  clean(hb); clean(hz);
  assert.ok(text(hb).includes("HTF bias ▲ BULLISH Lens B sweep · ▲ BULLISH GMI absorption · none"));
  assert.ok(text(hz).includes("HTF bias · NEUTRAL Lens B sweep · none GMI absorption · ▼ BEARISH"));
});

test("AMDIN-4 the amd_distribution_15r block: its plans and its own record; 0 setups reads \"No setups yet\"; absent reads \"Not in this answer\"", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const block = (d) => { const h = u.render(({ d }) => u.VariantBlock({ d }), d); clean(h); return h; };
  // Healthy: the long plan's levels, no short plan, the record of 5 setups.
  const h = block(F.booleans);
  const t = text(h);
  assert.match(t, /^amd_distribution_15r shadow · draw ≥ 1\.5R i Long shadow plan limit Entry 4,049\.85 Stop 4,044\.70 TP1 \/ TP2 4,058\.00 \/ 4,065\.30 RRR \(TP1\) 1\.58R Short shadow plan none No plan on this side: no distribution plan, or its draw target is under 1\.5R\. Setups 5 Mean R \+0\.92R Fill rate 80% Target rate 75%$/);
  // Zero setups: no rates at all, no plan on either side.
  const z = text(block(F.zero));
  assert.ok(z.endsWith("No setups yet"));
  assert.equal((z.match(/No plan on this side/g) ?? []).length, 2);
  assert.doesNotMatch(z, /%|Mean R|Fill rate|Target rate|Setups 0/);
  // A record that is null or junk is no setup either.
  const withRecord = (record) => ({ ...F.booleans, variants: { amd_distribution_15r: { ...F.booleans.variants.amd_distribution_15r, record } } });
  for (const record of [null, {}, { setups: null }, { setups: "5" }, { setups: 0, mean_r: 0, fill_rate: 0, target_rate: 0 }]) assert.ok(text(block(withRecord(record))).endsWith("No setups yet"), JSON.stringify(record));
  // Absent: no `variants`, null, {}, no amd_distribution_15r key, the key null: the heading and a quiet line, nothing else.
  for (const d of [u.AMD_NO_VARIANT, { ...F.booleans, variants: null }, { ...F.booleans, variants: {} }, { ...F.booleans, variants: { other: {} } }, { ...F.booleans, variants: { amd_distribution_15r: null } }, OLD, null]) {
    const a = text(block(d));
    assert.equal(a, "amd_distribution_15r shadow · draw ≥ 1.5R i Not in this answer.", JSON.stringify(d)?.slice(0, 60));
  }
  assert.equal(u.amdVariantOf(F.booleans), F.booleans.variants.amd_distribution_15r);
  assert.equal(u.amdVariantOf(u.AMD_NO_VARIANT), null);
  // On the page: next to the base agent, in the Shadow strategy panel's second column, after the recent setups.
  const p = page(u, F.booleans);
  assert.ok(p.indexOf("Recent shadow setups") < p.indexOf('data-variant="amd_distribution_15r"'));
  assert.ok(p.indexOf("Shadow strategy (amd_distribution)") < p.indexOf("Recent shadow setups"));
  // The base agent's own record is unchanged (8 setups), and the variant's is its own (5).
  assert.ok(text(p).includes("Setups 8 Mean R +0.46R Fill rate 88% Target rate 57%"));
  assert.ok(text(p).includes("Setups 5 Mean R +0.92R Fill rate 80% Target rate 75%"));
});

test("AMDIN-5 the shadow label: \"shadow · draw ≥ 1.5R\" in the shadow tone (violet) with an ⓘ: the same plan, the draw target at least 1.5R, recorded, never traded", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const h = u.render(({ d }) => u.VariantBlock({ d }), F.booleans);
  assert.ok(h.includes('<span class="chip border-ghost-fill/30 bg-ghost-fill/10 text-ghost">shadow · draw ≥ 1.5R</span>'));
  assert.ok(h.includes(`title="${attr(u.AMD_VARIANT_HINT)}"`));
  assert.equal(u.AMD_VARIANT_HINT, "The same plan as amd_distribution, taken only when its draw target is at least 1.5R from the entry. Recorded, never traded.");
  assert.equal(u.AMD_VARIANT_15R, "amd_distribution_15r");
  // No outcome is green or red and nothing in the block is bullish or bearish: it is a shadow record.
  assert.doesNotMatch(h, /text-bull|text-bear|emerald|rose/);
});

test("AMDIN-6 no new price: the variant shows only its own plan levels, in the page's one format, under the page's scale label", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const v = F.booleans.variants.amd_distribution_15r.plans.long;
  const levels = new Set([v.entry, v.stop, v.tp1, v.tp2].map(u.price));
  assert.deepEqual(prices(u.render(({ d }) => u.VariantBlock({ d }), F.booleans)), levels);
  assert.deepEqual(prices(u.render(({ d }) => u.VariantBlock({ d }), F.zero)), new Set());
  // The page: every price the variant adds is one of its plan levels.
  const withV = prices(page(u, F.booleans)), without = prices(page(u, u.AMD_NO_VARIANT));
  for (const p of withV) assert.ok(without.has(p) || levels.has(p), `a new price ${p}`);
  // The inputs carry no price.
  assert.deepEqual(prices(chips(u, F.booleans.inputs)), new Set());
  // One formatter (lib/intel.ts price) and one plan card for both agents; the shadow panel carries the scale label.
  const amd = src("pages/Amd.tsx");
  const block = amd.slice(amd.indexOf("export function VariantBlock"), amd.indexOf("function ShadowPlanPanel"));
  assert.doesNotMatch(block, /price\(|toFixed\(|Intl\./, "the variant formats no price itself: PlanCard does");
  assert.equal((amd.match(/<PlanCard /g) ?? []).length, 4, "two sides of the base agent, two of the variant");
  assert.match(page(u, F.booleans), />feed scale<\/span>/);
  assert.ok(page(u, F.booleans).includes(">feed scale · XAUUSD</span>"), "the heading's scale chip is kept, with no venue");
});

test("AMDIN-7 the old static chip is gone; VAL1's gate still shows \"not computed yet\" if it is ever off", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const amd = src("pages/Amd.tsx");
  for (const t of ["bars: feed 15m", "corrob: Lens B non-pricing", "HTF & corrob: not computed yet"]) assert.ok(!amd.includes(t), `Amd.tsx: no "${t}"`);
  for (const d of [F.booleans, F.zero, u.AMD3_SIGNED, OLD]) {
    const h = page(u, d);
    clean(h);
    assert.doesNotMatch(h, /bars: feed 15m|Lens B non-pricing|not computed yet/);
    assert.ok(h.includes('data-amd-inputs=""'));
  }
  // The gate (lib/intel.ts AMD_HTF_INPUTS_PASSED, true since #745): off, one off chip with its ⓘ and no reading.
  assert.equal(u.AMD_HTF_INPUTS_PASSED, true);
  const off = chips(u, F.booleans.inputs, false);
  assert.ok(off.includes('data-amd-inputs="not-computed"'));
  assert.ok(off.includes('text-off">HTF &amp; corroboration: not computed yet</span>'));
  assert.ok(off.includes(`title="${attr(u.AMD_HTF_NOT_COMPUTED_HINT)}"`));
  assert.doesNotMatch(off, /data-input=|BULLISH/);
  assert.equal(text(off), "HTF & corroboration: not computed yet i");
});

test("AMDIN-8 the render check registers the five cases, each with its shows and hides", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.AMD_INPUTS_VIEWS.map((v) => v.name), ["AmdInputsBooleans", "AmdInputsSigned", "AmdInputsVariantHealthy", "AmdInputsVariantZeroSetups", "AmdInputsNoVariant"]);
  for (const e of u.AMD_INPUTS_VIEWS) {
    assert.ok(u.VIEWS.includes(e), `${e.name} in the registry`);
    assert.ok(e.shows?.length && e.hides?.length, `${e.name} has shows and hides`);
    const h = u.render(e.View, e.fixture);
    clean(h);
    for (const t of e.shows) assert.ok(h.includes(t), `${e.name} shows ${t}`);
    for (const t of e.hides) assert.ok(!h.includes(t), `${e.name} hides ${t}`);
  }
  assert.ok(!("variants" in u.AMD_NO_VARIANT) && u.AMD_NO_VARIANT.inputs, "no variants, the rest as seeded");
});
