// Cloudflare refuses a Worker version with more than 128 text bindings (plain-text vars and secrets together,
// error 10055). The AI Worker crossed it on 2026-12-08 (#927, #930, #931 never went live), so CI now counts
// wrangler.jsonc's string vars plus the deploy workflow's --var flags plus the Worker's secrets.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ROOT = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), "utf8");

const CLOUDFLARE_TEXT_BINDING_LIMIT = 128;
// The AI Worker's secret_text bindings, from the Cloudflare API on 2026-12-09. A new `wrangler secret put` raises it:
// update this number in the same change.
const AI_WORKER_SECRETS = 12;

/** The keys of wrangler.jsonc's "vars" block whose values are strings (text bindings; comments ignored). */
function stringVars(text) {
  const start = text.indexOf('"vars": {');
  assert.ok(start >= 0, "wrangler.jsonc has a vars block");
  const keys = [];
  let depth = 0;
  for (const line of text.slice(start).split("\n")) {
    if (/^\s*\/\//.test(line)) continue;
    const m = depth === 1 && line.match(/^\s*"([A-Za-z0-9_]+)":\s*"/);
    if (m) keys.push(m[1]);
    depth += (line.match(/{/g) || []).length - (line.match(/}/g) || []).length;
    if (depth <= 0) break;
  }
  return keys;
}

test("TB-1 the AI Worker stays under Cloudflare's 128 text bindings", () => {
  const vars = stringVars(read("wrangler.jsonc"));
  assert.equal(new Set(vars).size, vars.length, "no var is declared twice");
  const deploy = read(".github/workflows/deploy-worker.yml").split("\n").find((l) => /\bwrangler\s+deploy\b/.test(l) && !/--dry-run/.test(l));
  assert.ok(deploy, "deploy-worker.yml deploys the Worker");
  const flags = (deploy.match(/--var\s+"/g) || []).length;
  const total = vars.length + flags + AI_WORKER_SECRETS;
  assert.ok(total <= CLOUDFLARE_TEXT_BINDING_LIMIT,
    `${vars.length} vars + ${flags} deploy --var + ${AI_WORKER_SECRETS} secrets = ${total} text bindings > ${CLOUDFLARE_TEXT_BINDING_LIMIT}`);
});

test("TB-2 the room-run readers are one list var, not five flags", () => {
  const vars = stringVars(read("wrangler.jsonc"));
  assert.ok(vars.includes("ROOM_RUNS_READERS"));
  assert.deepEqual(vars.filter((k) => /^ROOM_RUNS_READ_/.test(k)), []);
});

test("TB-3 PR-ALI0 (#943): the Algo Labs surfaces are one list var, and the Worker keeps at least one text binding free", () => {
  const text = read("wrangler.jsonc");
  const vars = stringVars(text);
  assert.ok(vars.includes("AL_INTEGRATION"));
  assert.deepEqual(vars.filter((k) => /^AL_(PM_SHADOW|SIGNAL_STAMP|WITNESS)_MODE$/.test(k)), [], "no per-surface switch var");
  assert.ok(!vars.includes("MODE_PROBATION"), "MODE_PROBATION is left to its code default (on) to keep a binding free");
  const deploy = read(".github/workflows/deploy-worker.yml").split("\n").find((l) => /\bwrangler\s+deploy\b/.test(l) && !/--dry-run/.test(l));
  const total = vars.length + (deploy.match(/--var\s+"/g) || []).length + AI_WORKER_SECRETS;
  assert.ok(CLOUDFLARE_TEXT_BINDING_LIMIT - total >= 1, `${total} of ${CLOUDFLARE_TEXT_BINDING_LIMIT}: at least one free`);
});
