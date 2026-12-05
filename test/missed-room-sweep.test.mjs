// DPG-3 (src/war-room.mjs MISSED_ROOM_CRON): the missed-room sweep 5 minutes after each 15m close, ahead of the +10
// sweep. Timing only: the same runMissedWarRoom (idempotent per bar), and a decision only for a room the sweep ran.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MISSED_ROOM_CRON, MISSED_ROOM_AFTER_MS, earlySweepDecides, runMissedWarRoom } from "../src/war-room.mjs";
import { LEDGER_CRON } from "../src/signal-ledger.mjs";
import { PARITY_SWEEP_CRON } from "../src/parity-sweep.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** The minutes of the hour a 5-field cron's minute field fires on (a, a-b/s, a star with a step, or a list). */
const minutes = (cron) => {
  const f = cron.split(" ")[0], out = new Set();
  for (const part of f.split(",")) {
    const [range, step] = part.split("/"), s = step ? Number(step) : 1;
    const [a, b] = range === "*" ? [0, 59] : range.includes("-") ? range.split("-").map(Number) : [Number(range), step ? 59 : Number(range)];
    for (let m = a; m <= b; m += s) out.add(m);
  }
  return out;
};

test("DPG3-1 the cron: :05, :20, :35, :50, past the 4-minute guard, declared in wrangler, meeting no other cron", () => {
  assert.equal(MISSED_ROOM_CRON, "5-59/15 * * * *");
  assert.deepEqual([...minutes(MISSED_ROOM_CRON)], [5, 20, 35, 50]);
  for (const m of minutes(MISSED_ROOM_CRON)) assert.ok((m % 15) * 60_000 >= MISSED_ROOM_AFTER_MS, `${m}: at least MISSED_ROOM_AFTER_MS after its close`);
  const crons = JSON.parse(read("wrangler.jsonc").replace(/^\s*\/\/.*$/gm, "").match(/"crons":\s*(\[[^\]]*\])/)[1]);
  assert.deepEqual(crons, ["6 * * * *", "10-59/15 * * * *", "5-59/15 * * * *", "2-59/5 * * * *"]);
  for (const other of [LEDGER_CRON, PARITY_SWEEP_CRON, "6 * * * *"]) {
    const both = [...minutes(MISSED_ROOM_CRON)].filter((m) => minutes(other).has(m));
    assert.deepEqual(both, [], `${other}: no shared minute`);
  }
});

test("DPG3-2 idempotent: a room already started is left to its queue task; the sweep decides only a room it ran", async () => {
  assert.equal(earlySweepDecides({ status: "ran" }), true);
  for (const status of ["already_started", "too_soon", "market_closed", "failed", "disabled", "unavailable"]) assert.equal(earlySweepDecides({ status }), false, status);
  assert.equal(earlySweepDecides(null), false);
  // Before the 4-minute guard nothing is read; with the room's brief written, nothing is run.
  const close = Date.parse("2026-12-04T03:15:00Z");
  const env = { WAR_ROOM_ENABLED: "true", DB: { prepare: () => ({ bind: () => ({ first: async () => ({ x: 1 }), run: async () => ({}) }), run: async () => ({}), first: async () => ({ x: 1 }) }), batch: async () => [], exec: async () => {} } };
  assert.equal((await runMissedWarRoom(env, { now: close + 3 * 60_000 })).status, "too_soon");
  const r = await runMissedWarRoom(env, { now: close + 5 * 60_000 });
  assert.deepEqual(r, { status: "already_started", bar_time: "2026-12-04T03:15:00.000Z" }, "a started room is never run again");
});

test("DPG3-3 the scheduled handler: the early sweep runs before the ledger step, returns, and decides only via earlySweepDecides; the +10 sweep is unchanged", () => {
  const src = read("src/index.ts");
  assert.match(src, /if \(event\.cron === MISSED_ROOM_CRON\) \{\n\s+if \(idle\) return;\n\s+ctx\.waitUntil\(runMissedWarRoom\(env\)\.then\(async \(r\) => \{\n[^\n]*\n\s+if \(earlySweepDecides\(r\)\) await decideBar\(env, null\);/);
  assert.ok(src.indexOf("event.cron === MISSED_ROOM_CRON") < src.indexOf("if (event.cron === LEDGER_CRON) {"));
  assert.match(src, /ctx\.waitUntil\(runMissedWarRoom\(env\)\.then\(r => \{\n\s+if \(r\.status === "ran" \|\| r\.status === "failed"\) console\.log\("war_room_missed", JSON\.stringify\(r\)\);\n\s+\}\)\.catch\([^\n]*\)\.then\(\(\) => decideBar\(env, null\)\)\);/, "the +10 sweep as before");
});
