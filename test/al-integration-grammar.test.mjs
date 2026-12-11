// AL_INTEGRATION's write grammar (src/feature-switches.mjs alIntegrationAccepts): the row no longer lists every
// combination, so `accepts` must take exactly the set the old list held — every canonical surface=mode list and "off" —
// and nothing else. The old list is rebuilt here the way the row used to build it (3^surfaces entries).
import test from "node:test";
import assert from "node:assert/strict";
import { AL_INTEGRATION_SURFACES, AL_INTEGRATION_MODES, formatAlIntegration } from "../src/al-integration.mjs";
import { alIntegrationAccepts, switchByKey, normalizeValue, validOverride } from "../src/feature-switches.mjs";

const OLD_VALUES = AL_INTEGRATION_SURFACES.reduce((acc, k) => acc.flatMap((p) => AL_INTEGRATION_MODES.map((m) => ({ ...p, [k]: m }))), [{}])
  .map((p) => formatAlIntegration(p) || "off");
const OLD = new Set(OLD_VALUES);

test("ALI-1 accepts every value the old 3^n list held, and the row's values are a small subset of it", () => {
  assert.equal(OLD_VALUES.length, 3 ** AL_INTEGRATION_SURFACES.length);
  assert.equal(OLD.size, OLD_VALUES.length, "the old list had no duplicates");
  for (const v of OLD_VALUES) assert.equal(alIntegrationAccepts(v), true, v);
  const row = switchByKey("AL_INTEGRATION");
  assert.equal(row.accepts, alIntegrationAccepts);
  assert.ok(row.values.length < 2 * AL_INTEGRATION_SURFACES.length + 2, `row lists ${row.values.length} values`);
  for (const v of row.values) assert.ok(OLD.has(v), `row value ${v} was in the old list`);
  for (const v of OLD_VALUES) assert.deepEqual(normalizeValue(row, v), { value: v }, v);
});

test("ALI-2 rejects what the old list rejected: every one- and two-pair string, in any order and with any mode", () => {
  const pairs = AL_INTEGRATION_SURFACES.flatMap((k) => AL_INTEGRATION_MODES.map((m) => `${k}=${m}`));
  const candidates = [...pairs, ...pairs.flatMap((a) => pairs.map((b) => `${a},${b}`))];
  let rejected = 0;
  for (const v of candidates) {
    assert.equal(alIntegrationAccepts(v), OLD.has(v), v);
    if (!OLD.has(v)) rejected += 1;
  }
  assert.ok(rejected > 0, "the sample holds non-canonical lists (wrong order, duplicates, =off pairs)");
});

test("ALI-3 rejects malformed values", () => {
  const [a, b] = AL_INTEGRATION_SURFACES;
  const bad = [
    "", " ", ",", "on", "record", "OFF", "off,off", `off,${a}=on`, `${a}=on,off`, `${a}=on,`, `,${a}=on`, `${a}=on,,${b}=on`,
    `${a}=`, `=on`, `${a}`, `${a}=on=on`, `${a}=ON`, `${a.toUpperCase()}=on`, ` ${a}=on`, `${a}=on `, `${a} =on`, `${a}= on`,
    `${a}=maybe`, `nope=on`, `${a}=on,nope=record`, `${a}=off`, `${a}=on,${b}=off`, `${b}=on,${a}=on`, `${a}=on,${a}=record`,
    `${a}=on;${b}=on`, `${a}:on`, `${a}=on\n`, "__proto__=on", "constructor=on", "toString=on"
  ];
  for (const v of bad) {
    assert.equal(OLD.has(v), false, `fixture ${JSON.stringify(v)} must be outside the old list`);
    assert.equal(alIntegrationAccepts(v), false, JSON.stringify(v));
  }
  for (const v of [null, undefined, 0, 1, true, {}, [], ["off"], [`${a}=on`]]) assert.equal(alIntegrationAccepts(v), false, String(v));
});

test("ALI-4 a stored override (the env form: \"off\" is stored as \"\") is valid only when the old list held its value", () => {
  const row = switchByKey("AL_INTEGRATION");
  const [a, b] = AL_INTEGRATION_SURFACES;
  for (const v of [OLD_VALUES[0], OLD_VALUES[OLD_VALUES.length - 1], `${a}=record`, `${a}=record,${b}=on`]) {
    assert.ok(OLD.has(v));
    assert.equal(validOverride(row, { value: v === "off" ? "" : v }), true, v);
  }
  for (const v of [`${b}=on,${a}=record`, `${a}=off`, "nope=on", "off", ","]) assert.equal(validOverride(row, { value: v }), false, v);
});
