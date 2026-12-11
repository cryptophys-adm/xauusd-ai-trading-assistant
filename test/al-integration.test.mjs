// RFC #943 PR-ALI0: AL_INTEGRATION, one list var for every Algo Labs integration surface (src/al-integration.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseAlIntegration, alIntegrationMode, formatAlIntegration, AL_INTEGRATION_SURFACES } from "../src/al-integration.mjs";
import { modeProbationMode } from "../src/mode-shadow.mjs";

test("ALI0-1 the parser: code default off everywhere; unknown surfaces or modes are off; on parses", () => {
  const off = { pm_shadow: "off", signal_stamp: "off", witness: "off", entry: "off" };
  for (const raw of [undefined, null, "", "  ", 1, "nonsense", "pm_shadow", "pm_shadow=", "=record", "pm_shadow=live", "pm_shadow=record=on", "PM-SHADOW=record"]) assert.deepEqual(parseAlIntegration(raw), off, String(raw));
  assert.deepEqual(parseAlIntegration("pm_shadow=record"), { ...off, pm_shadow: "record" });
  assert.deepEqual(parseAlIntegration(" PM_SHADOW = Record , witness=on, bogus=on, signal_stamp=maybe "), { ...off, pm_shadow: "record", witness: "on" });
  assert.equal(parseAlIntegration("pm_shadow=record,pm_shadow=off").pm_shadow, "off", "the last pair for a surface wins");
  assert.equal(alIntegrationMode({ AL_INTEGRATION: "pm_shadow=record" }, "pm_shadow"), "record");
  assert.equal(alIntegrationMode({ AL_INTEGRATION: "pm_shadow=record" }, "signal_stamp"), "off");
  assert.equal(alIntegrationMode({ AL_INTEGRATION: "pm_shadow=record" }, "nope"), "off");
  assert.equal(alIntegrationMode({}, "pm_shadow"), "off");
  assert.equal(formatAlIntegration(parseAlIntegration("witness=on,pm_shadow=record")), "pm_shadow=record,witness=on");
  assert.equal(formatAlIntegration(parseAlIntegration("")), "");
  // Stage E (AL-ENTRY, 2026-12-11) added the fourth surface, entry (test/al-entry.test.mjs AE-1).
  assert.deepEqual([...AL_INTEGRATION_SURFACES], ["pm_shadow", "signal_stamp", "witness", "entry"]);
});

test("ALI0-2 wrangler: pm_shadow=record only; MODE_PROBATION left to its code default, still on", () => {
  const w = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const m = w.match(/^\s*"AL_INTEGRATION":\s*"([^"]*)"/m);
  assert.ok(m, "AL_INTEGRATION is set");
  assert.deepEqual(parseAlIntegration(m[1]), { pm_shadow: "record", signal_stamp: "off", witness: "off", entry: "off" }, "wrangler leaves entry at its code default, off");
  assert.doesNotMatch(w, /^\s*"MODE_PROBATION":/m);
  assert.equal(modeProbationMode({}), "on", "unset, the probation is on as it was in wrangler");
});
