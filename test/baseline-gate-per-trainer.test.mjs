// The baseline's promotion gate reads only the current trainer's prospective record (2026-12-15, after
// MODEL_BASELINE_REGULARIZED went on): a regularized model never passes on the fixed-L2 trainer's record.
// BG-1 the trainer tag on a baseline and its shadow predictions; BG-2 the record per trainer, a row without a tag
// being fixed-L2's; BG-3 the hourly run: the same stored rows promote the fixed-L2 model and not a regularized one.
import test from "node:test";
import assert from "node:assert/strict";
import {
  trainBaseline, shadowPredictions, prospectiveRecord, runModelBaseline, readBaseline, trainerOf,
  TRAINER_FIXED_L2, TRAINER_REGULARIZED
} from "../src/model-baseline.mjs";

const kv = () => { const m = new Map(); return { m, async get(k) { return m.get(k) ?? null; }, async put(k, v) { m.set(k, v); } }; };
function rng(seed = 7) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }
const T0 = Date.parse("2026-11-01T00:00:00Z");
/** Synthetic rows: the H1 lean predicts the label (as test/model-baseline.test.mjs). */
function rows(n, seed) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const lean = r() * 2 - 1, noise = r() * 2 - 1;
    const up = r() < 1 / (1 + Math.exp(-3 * lean));
    const lab = { long: { outcome: up ? "target" : "stop", r: up ? 1.5 : -1 }, short: { outcome: up ? "stop" : "target", r: up ? -1 : 1.5 } };
    return { bar_close: new Date(T0 + i * 900_000).toISOString(), features: { w_h1_lean: lean, noise, w_h1_available: 1 }, labels: { tight: lab, wide: lab } };
  });
}
/** Stored rows whose shadow predictions came from the fixed-L2 baseline `b`: a record that passes the gate. */
function withShadow(b, list, { dropTag = false } = {}) {
  return list.map((r) => {
    const s = shadowPredictions(b, r.features);
    if (dropTag) delete s.trainer;
    return { ...r, shadow: s };
  });
}

test("BG-1 a baseline and its shadow predictions carry the trainer that fitted them; an untagged one is fixed-L2's", () => {
  const train = rows(400, 7);
  const fixed = trainBaseline(train, { now: T0 });
  const reg = trainBaseline(train, { now: T0, regularized: true });
  assert.equal(fixed.trainer, TRAINER_FIXED_L2);
  assert.equal(reg.trainer, TRAINER_REGULARIZED);
  assert.equal(shadowPredictions(fixed, { w_h1_lean: 0.5, noise: 0 }).trainer, "fixed_l2");
  assert.equal(shadowPredictions(reg, { w_h1_lean: 0.5, noise: 0 }).trainer, "regularized");
  assert.equal(trainerOf({}), "fixed_l2", "a prediction stored before the tag");
  assert.equal(trainerOf(null), "fixed_l2");
  assert.equal(trainerOf({ trainer: "regularized" }), "regularized");
  assert.equal(trainerOf({ trainer: "bogus" }), "fixed_l2");
});

test("BG-2 the prospective record per trainer: only that trainer's predictions count; without a trainer, every row (the GBM's call)", () => {
  const fixed = trainBaseline(rows(400, 7), { now: T0 });
  const reg = trainBaseline(rows(400, 7), { now: T0, regularized: true });
  const later = rows(400, 11);
  const mixed = [...withShadow(fixed, later.slice(0, 150)), ...withShadow(fixed, later.slice(150, 250), { dropTag: true }), ...withShadow(reg, later.slice(250))];
  assert.equal(prospectiveRecord(mixed).tight_long.n, 400, "no trainer: every row, as before");
  assert.equal(prospectiveRecord(mixed, { trainer: "fixed_l2" }).tight_long.n, 250, "tagged and untagged fixed-L2 rows");
  assert.equal(prospectiveRecord(mixed, { trainer: "regularized" }).tight_long.n, 150, "the regularized rows only");
  assert.deepEqual(prospectiveRecord(withShadow(fixed, later), { trainer: "regularized" }), {}, "no regularized prediction yet: no record");
  // A row without a shadow never counts for a trainer.
  assert.deepEqual(prospectiveRecord(later.map((r) => ({ ...r, shadow: null })), { trainer: "fixed_l2" }), {});
});

test("BG-3 the hourly run: the fixed-L2 record promotes the fixed-L2 model and never a regularized one", async () => {
  const fixed = trainBaseline(rows(400, 7), { now: T0 });
  // 700 later decisions with the fixed-L2 model's shadow predictions: well past the gate (300 a side, skill, AUC).
  const stored = withShadow(fixed, rows(700, 13));
  const now = T0 + 30 * 86_400_000;

  const offEnv = { SIGNAL_CACHE: kv() };
  const off = await runModelBaseline(offEnv, { now, loadRows: async () => stored });
  assert.equal(off.promotion, "promoted", "control: the fixed-L2 model passes on its own record");
  assert.equal((await readBaseline(offEnv)).trainer, "fixed_l2");

  const onEnv = { SIGNAL_CACHE: kv(), MODEL_BASELINE_REGULARIZED: "on" };
  const on = await runModelBaseline(onEnv, { now, loadRows: async () => stored });
  const saved = await readBaseline(onEnv);
  assert.equal(saved.trainer, "regularized");
  assert.equal(on.promotion, "not_promoted", "the regularized model cannot pass on the fixed-L2 record");
  assert.deepEqual(saved.prospective, {}, "its record starts empty");
  assert.match(saved.promotion.reason, /no prospective record/);

  // Once it has its own record, the same gate applies to it.
  const reg = trainBaseline(rows(400, 7), { now: T0, regularized: true });
  const own = [...stored, ...withShadow(reg, rows(700, 17))];
  const onEnv2 = { SIGNAL_CACHE: kv(), MODEL_BASELINE_REGULARIZED: "on" };
  const on2 = await runModelBaseline(onEnv2, { now, loadRows: async () => own });
  assert.equal((await readBaseline(onEnv2)).prospective.tight_long.n, 700, "only its own 700 predictions");
  assert.equal(on2.promotion, "promoted");
});
