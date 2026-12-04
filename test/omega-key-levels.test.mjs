// Owner 2026-11-12: "apakah di omega chart bisa ditampilkan key level yang diambil dari war room ?" → "kerjakan
// sekarang, tampilan sesuai usulan". The Omega chart draws the War Room's six candidate zones nearest to price
// (one shared selection), coloured by role, shaded by strength, behind a toggle; since 2026-11-12 as transparent
// blocks, not lines ("jangan berupa garis supaya tidak ambigu dengan garis posisi").
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nearestCandidates, withAlpha, smcIctZones, smcTag, confluenceZones, keyZoneSelection, confluenceWords, NO_CONFLUENCE_NOTE } from "../workers/xauusd-nexus-dashboard/ui/src/lib/keyZones.ts";

const ui = (p) => readFileSync(new URL(`../workers/xauusd-nexus-dashboard/ui/src/${p}`, import.meta.url), "utf8");

test("K1. the six candidates nearest to price, listed highest first; nothing without a price", () => {
  const z = (low, high, role = "support") => ({ low, high, price: (low + high) / 2, role, strength: "medium" });
  const k = { price: 4100, candidates: [z(4000, 4002), z(4098, 4099), z(4101, 4103, "resistance"), z(4110, 4111, "resistance"), z(4090, 4092), z(4120, 4121, "resistance"), z(4080, 4081), z(4200, 4201, "resistance"), { low: "x", high: 1 }] };
  const out = nearestCandidates(k, 6);
  assert.equal(out.length, 6);
  assert.deepEqual(out.map((x) => x.low), [4120, 4110, 4101, 4098, 4090, 4080], "nearest six, highest first; the far and malformed zones are dropped");
  assert.deepEqual(nearestCandidates({ candidates: [z(1, 2)] }), []);
  assert.deepEqual(nearestCandidates(null), []);
  assert.equal(withAlpha("#34d399", 0.5), "rgba(52, 211, 153, 0.5)");
});

test("K2. the War Room panel and the Omega chart use the same selection (keyZoneSelection: SMC/ICT confluence by default, All on request)", () => {
  const warRoom = ui("components/KeyLevels.tsx");
  assert.match(warRoom, /keyZoneSelection\(g\?\.strategy, \{ all: allZones \}\)/);
  const omega = ui("pages/Omega.tsx");
  assert.match(omega, /get<any>\("\/api\/conclusion\/global"\)/);
  assert.match(omega, /keyZoneSelection\(strategy, \{ all \}\)/);
  for (const src of [warRoom, omega]) assert.match(src, />\s*All\s*</, "an All toggle (English UI, AGENTS.md rule 9)");
});

test("K3. the Omega chart draws each zone as a transparent block, never a line, behind a Key Levels toggle, and says which prices they are on", () => {
  // Owner 2026-11-12: "ubah key level di chart omega menjadi block zone transparans, jangan berupa garis supaya tidak
  // ambigu dengan garis posisi".
  const omega = ui("pages/Omega.tsx");
  assert.match(omega, /const \[showKeyLevels, setShowKeyLevels\] = useState\(true\)/, "on by default");
  assert.match(omega, /"Key Levels SMC\/ICT" : "Key Levels"\} \(\{keyZones\.length\}\)/);
  assert.match(omega, /series\.attachPrimitive\(bands\)/);
  assert.match(omega, /bandsRef\.current\?\.setZones\(showKeyLevels \? keyZones\.map/);
  assert.match(omega, /KEY_STRENGTH_FILL/);
  // Owner 2026-11-12: "label rentang harga juga ditampilkan di atas zone".
  assert.match(omega, /\$\{num\(z\.low, digits\)\}–\$\{num\(z\.high, digits\)\}/, "the label carries the zone's price range");
  assert.doesNotMatch(omega, /addLine\(z\.(high|low)/, "no zone is a price line");
  assert.doesNotMatch(omega, /LargeDashed/);
  assert.match(omega, /on feed prices \(OANDA\); broker prices may differ/);
  assert.match(omega, /keyZones, showKeyLevels, digits\]\);/, "the blocks redraw when the zones, the toggle or the digits change");
});

test("K4. the blocks: a translucent band from low to high behind the candles, a thin zone still visible, its label above it", async () => {
  const { KeyZoneBands } = await import("../workers/xauusd-nexus-dashboard/ui/src/lib/keyZoneBands.ts");
  const bands = new KeyZoneBands();
  let updates = 0;
  // 1 price unit = 10 px, price 4000 at y 200; pixel ratio 2.
  bands.attached({ series: { priceToCoordinate: (p) => 200 - (p - 4000) * 10 }, requestUpdate: () => { updates += 1; } });
  bands.setZones([
    { low: 4010, high: 4012, fill: "rgba(248, 81, 73, 0.2)", text: "rgba(248, 81, 73, 0.85)", label: "KL R · strong" },
    { low: 3999.9, high: 4000, fill: "rgba(34, 211, 238, 0.13)", text: "rgba(34, 211, 238, 0.85)", label: "KL at price · medium" }
  ]);
  assert.equal(updates, 1, "a new set redraws the chart");
  const [bandView, labelView] = bands.paneViews();
  assert.deepEqual([bandView.zOrder(), labelView.zOrder()], ["bottom", "top"], "the bands behind the candles, the labels in front");
  const ops = [];
  const ctx = { set fillStyle(v) { ops.push(["style", v]); }, set font(v) {}, set textBaseline(v) { ops.push(["baseline", v]); }, fillRect: (...a) => ops.push(["rect", ...a]), fillText: (t, x, y) => ops.push(["text", t, x, y]), measureText: (t) => ({ width: t.length * 10 }) };
  const target = { useBitmapCoordinateSpace: (f) => f({ context: ctx, bitmapSize: { width: 1000, height: 800 }, verticalPixelRatio: 2, horizontalPixelRatio: 2 }) };
  const r = { drawBackground: (t) => bandView.renderer().draw(t), draw: (t) => labelView.renderer().draw(t) };
  r.drawBackground(target);
  const rects = ops.filter((o) => o[0] === "rect");
  assert.deepEqual(rects[0], ["rect", 0, 160, 1000, 40], "4012-4010: y 80-100 css, 160-200 bitmap, the pane's whole width");
  assert.deepEqual(rects[1], ["rect", 0, 398, 1000, 6], "a 1-px zone (y 200-201) is drawn 3 px tall around it (199-202)");
  assert.ok(ops.some((o) => o[0] === "style" && o[1] === "rgba(248, 81, 73, 0.2)"), "translucent fill");
  assert.equal(ops.filter((o) => o[0] === "text").length, 0, "no text behind the candles");
  ops.length = 0;
  r.draw(target);
  assert.deepEqual(ops.filter((o) => o[0] === "text").map((o) => [o[1], o[3]]), [["KL R · strong", 158], ["KL at price · medium", 396]], "the labels in front, just above each zone's top edge");
  assert.deepEqual(ops.filter((o) => o[0] === "baseline").map((o) => o[1]), ["bottom"]);
  assert.equal(ops.filter((o) => o[0] === "rect").length, 2, "each label on a dark backing");
  ops.length = 0;
  bands.detached();
  r.drawBackground(target);
  r.draw(target);
  assert.equal(ops.length, 0, "detached: nothing drawn");
});

// Owner 2026-12-04: "yang diminta itu hanya tampilkan key level di omega yang titiknya bertemu dengan smc/ict karena kalau
// sekarang sangat noise dan berimpitan". Display only.
const cand = (low, high, role = "support", strength = "medium") => ({ low, high, price: (low + high) / 2, role, strength, candidate: true, label: `zone ${low}` });
const smc = (low, high, tf, basis, freshness = "fresh") => ({ low, high, tf, basis, side: "demand", ds: { freshness } });

test("K5. confluence: a candidate shows only when its band meets an SMC/ICT zone (adjacent counts), tagged with basis and timeframe, worn when the zone is", () => {
  const k = { price: 100, candidates: [cand(90, 92), cand(95, 96), cand(103, 104, "resistance"), cand(110, 111, "resistance")] };
  const zones = [smc(91, 91.5, "1H", "ob"), smc(96, 97, "4H", "fvg", "worn"), smc(105, 106, "15m", "breaker")];
  const out = confluenceZones(k, zones);
  // 90-92 meets the 1H OB (overlap); 95-96 touches the 4H FVG at 96 (adjacent counts); 103-104 and 110-111 meet nothing.
  assert.deepEqual(out.map((z) => [z.low, z.high, z.tags, z.worn]), [[95, 96, ["4H FVG"], true], [90, 92, ["1H OB"], false]]);
  assert.equal(confluenceWords(out[0]), "4H FVG · worn");
  assert.equal(confluenceWords(out[1]), "1H OB");
  assert.equal(confluenceWords({ label: "plain" }), "");
  assert.equal(smcTag({ tf: "15m", basis: "breaker" }), "15m breaker");
  assert.equal(smcTag({ basis: "sd_confirmed" }), "OB+SD");
  // No overlap at all: nothing.
  assert.deepEqual(confluenceZones(k, [smc(200, 201, "1D", "ob")]), []);
  // A candidate meeting several zones lists them highest timeframe first.
  const many = confluenceZones({ price: 100, candidates: [cand(90, 95)] }, [smc(90, 91, "15m", "ob"), smc(94, 96, "1D", "fvg")]);
  assert.deepEqual(many[0].tags, ["1D FVG", "15m OB"]);
});

test("K6. merge: same-role bands that meet become one band (low to high, the stronger strength, tags joined); other roles never merge; the nearest six, highest first", () => {
  const k = { price: 100, candidates: [cand(90, 92, "support", "medium"), cand(91.5, 93, "support", "strong"), cand(93, 94, "support"), cand(92, 93, "resistance")] };
  const zones = [smc(90, 94, "1H", "ob"), smc(92.5, 93.5, "4H", "fvg")];
  const out = confluenceZones(k, zones);
  const sup = out.filter((z) => z.role === "support");
  assert.equal(sup.length, 1, "the three support bands chain into one (90-92, 91.5-93, 93-94: adjacent at 93)");
  assert.deepEqual([sup[0].low, sup[0].high, sup[0].strength, sup[0].merged], [90, 94, "strong", 3]);
  assert.deepEqual(sup[0].tags.sort(), ["1H OB", "4H FVG"]);
  assert.equal(out.filter((z) => z.role === "resistance").length, 1, "a resistance band over a support band stays apart");
  // At most six, nearest to price, listed highest first.
  const wide = { price: 100, candidates: Array.from({ length: 9 }, (_, i) => cand(80 + i * 4, 81 + i * 4)) };
  const sel = confluenceZones(wide, [smc(70, 130, "1D", "ob")]);
  assert.equal(sel.length, 6);
  assert.ok(sel.every((z, i) => i === 0 || sel[i - 1].high >= z.high));
});

test("K7. the selection: SMC/ICT zones from KEY_LEVEL_SET record (key_level_set.reading) or smc_ict (key_levels itself); none (all, or an empty reading) shows nothing with the note; All is today's six", () => {
  const key_levels = { price: 100, candidates: [cand(90, 92), cand(103, 104, "resistance")] };
  const record = { key_levels, key_level_set: { mode: "record", reading: { zones: [smc(91, 91.5, "1H", "ob")] } } };
  assert.equal(smcIctZones(record).length, 1);
  const r = keyZoneSelection(record);
  assert.deepEqual([r.mode, r.zones.length, r.note, r.total], ["smc_ict", 1, null, 2]);
  // smc_ict: the live set is the SMC/ICT set; every candidate is its own confluence.
  const live = { key_levels: { price: 100, key_level_set: "smc_ict", zones: [{ ...cand(90, 92), tf: "4H", basis: "breaker" }], candidates: [{ ...cand(90, 92), tf: "4H", basis: "breaker" }] } };
  assert.deepEqual(keyZoneSelection(live).zones.map((z) => z.tags), [["4H breaker"]]);
  // "all" (no SMC/ICT set) and an empty reading: nothing, with the note.
  for (const s of [{ key_levels }, { key_levels, key_level_set: { mode: "record", reading: { zones: [] } } }, null]) {
    const e = keyZoneSelection(s);
    assert.deepEqual([e.zones.length, e.note], [0, NO_CONFLUENCE_NOTE]);
  }
  // All: today's six nearest, no note.
  const a = keyZoneSelection(record, { all: true });
  assert.deepEqual([a.mode, a.zones.length, a.note], ["all", 2, null]);
  assert.deepEqual(a.zones, nearestCandidates(key_levels, 6));
});
