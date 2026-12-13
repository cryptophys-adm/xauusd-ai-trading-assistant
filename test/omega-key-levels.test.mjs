// Owner 2026-11-12: "apakah di omega chart bisa ditampilkan key level yang diambil dari war room ?" → "kerjakan
// sekarang, tampilan sesuai usulan". The Omega chart draws the War Room's six candidate zones nearest to price
// (one shared selection), coloured by role, shaded by strength, behind a toggle; since 2026-11-12 as transparent
// blocks, not lines ("jangan berupa garis supaya tidak ambigu dengan garis posisi").
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nearestCandidates, withAlpha, keyZoneSelection, confluenceWords, NO_CONFLUENCE_NOTE } from "../workers/xauusd-nexus-dashboard/ui/src/lib/keyZones.ts";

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
  assert.match(warRoom, /keyZoneSelection\(g, \{ all: allZones \}\)/);
  const omega = ui("pages/Omega.tsx");
  assert.match(omega, /get<any>\("\/api\/conclusion\/global"\)/);
  assert.match(omega, /keyZoneSelection\(global, \{ all \}\)/);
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
  assert.match(omega, /on feed prices; broker prices may differ/);
  assert.doesNotMatch(omega, /\(OANDA\)/, "no venue named (owner rule)");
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

// Owner 2026-12-04: "yang diminta itu hanya tampilkan key level di omega yang titiknya bertemu dengan smc/ict ...". The
// selection is the Worker's (src/key-level-confluence.mjs, test/key-level-confluence.test.mjs); the page draws it.
const cand = (low, high, role = "support") => ({ low, high, price: (low + high) / 2, role, strength: "medium", candidate: true });

test("K5. the page draws the Worker's confluence: the nearest six, highest first; the note when there is none; All is today's six", () => {
  const key_levels = { price: 100, candidates: [cand(90, 92), cand(103, 104, "resistance")] };
  const conf = { zone_set: "smc_ict_confluence", zones: [{ ...cand(90, 92), basis: "ob", tf: "1H", side: "demand", tags: ["1H OB"], worn: true, merged: 1 }], note: null };
  const r = keyZoneSelection({ strategy: { key_levels }, key_level_confluence: conf });
  assert.deepEqual([r.mode, r.zones.length, r.note, r.total], ["smc_ict", 1, null, 2]);
  assert.equal(confluenceWords(r.zones[0]), "1H OB · worn");
  assert.equal(confluenceWords(cand(1, 2)), "");
  // None meet, or no confluence sent (KEY_LEVEL_SET all), or no global: nothing, with the note.
  for (const g of [{ strategy: { key_levels }, key_level_confluence: { zones: [], note: NO_CONFLUENCE_NOTE } }, { strategy: { key_levels } }, null]) {
    const e = keyZoneSelection(g);
    assert.deepEqual([e.zones.length, e.note], [0, NO_CONFLUENCE_NOTE]);
  }
  // At most six, nearest to price, highest first.
  const many = { strategy: { key_levels }, key_level_confluence: { zones: Array.from({ length: 9 }, (_, i) => cand(80 + i * 4, 81 + i * 4)) } };
  const six = keyZoneSelection(many).zones;
  assert.equal(six.length, 6);
  assert.ok(six.every((z, i) => i === 0 || six[i - 1].high >= z.high));
  // All: today's six nearest candidates, no note.
  const a = keyZoneSelection({ strategy: { key_levels }, key_level_confluence: conf }, { all: true });
  assert.deepEqual([a.mode, a.note], ["all", null]);
  assert.deepEqual(a.zones, nearestCandidates(key_levels, 6));
});
