// SW2: the published record shape of the Macro and Technical cards (src/witness-parts.d.mts) and its sample record
// (test/fixtures/witness-parts-sample.json), which Nexus builds against before the engine change lands. Price-free.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sample = JSON.parse(readFileSync(new URL("./fixtures/witness-parts-sample.json", import.meta.url), "utf8"));
const types = readFileSync(new URL("../src/witness-parts.d.mts", import.meta.url), "utf8");
const PART_FIELDS = ["lean", "side", "weight", "share", "status", "counts", "at", "reason", "tf", "refs", "key"];

test("WP-1 the sample record: both cards, every part with the published fields, statuses and refs from the type; no price", () => {
  assert.deepEqual([sample.witness_rule, sample.macro.key, sample.technical.key], ["sw2", "MACRO", "TECHNICAL"]);
  assert.deepEqual(Object.keys(sample.macro.parts), ["drivers", "calendar", "news", "room"]);
  assert.deepEqual(Object.keys(sample.technical.parts), ["trend_tf", "zones", "regime", "session", "structure", "liquidity", "amd", "patterns", "harmonics"]);
  for (const card of [sample.macro, sample.technical]) {
    for (const [name, p] of Object.entries(card.parts)) {
      for (const f of PART_FIELDS) assert.ok(f in p, `${card.key}.${name}.${f}`);
      assert.ok(["fresh", "stale", "absent", "context"].includes(p.status), `${name}: ${p.status}`);
      if (!p.counts) assert.equal(p.weight, 0, `${name}: a part that does not count weighs nothing`);
      for (const r of p.refs) assert.match(types, new RegExp(`"${r.view}"`), `${name}: view ${r.view} is in WitnessRefView`);
    }
    // The card: the sum of its counting parts; the shares sum to 1.
    const on = Object.values(card.parts).filter((p) => p.counts);
    assert.ok(Math.abs(on.reduce((s, p) => s + p.weight, 0) - card.weight) < 1e-3, card.key);
    assert.ok(Math.abs(on.reduce((s, p) => s + p.share, 0) - 1) < 1e-3, card.key);
  }
  assert.equal(sample.macro.parts.room.counts, false, "the macro room is the narrative: context, not counted");
  assert.ok(sample.technical.parts.patterns.refs.some((r) => r.excluded_by), "an object voted via Strategy agents stays drawn and marked");
  assert.doesNotMatch(JSON.stringify(sample), /\d{3,}\.\d/, "no price");
});
