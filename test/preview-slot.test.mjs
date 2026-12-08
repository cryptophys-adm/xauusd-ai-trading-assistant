// The isolated preview's concurrency (CI-only PR, orchestrator 2026-12-02): one concurrency group per pull request
// (a push supersedes only its own PR's older run; no PR evicts another's pending run) and, inside preview-e2e, the
// preview slot: the one consumer of the shared preview queue is the lock. Pins on .github/workflows/deploy-preview-worker.yml
// and a simulation of the slot step's bash with local shims for npx, gh and sleep (no network, no Cloudflare, no GitHub).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, chmodSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORKFLOW = readFileSync(new URL("../.github/workflows/deploy-preview-worker.yml", import.meta.url), "utf8");

/** The `run:` block of the step named `name` (YAML literal block, 10-space indented). */
function stepRun(name) {
  const at = WORKFLOW.indexOf(`- name: ${name}`);
  assert.ok(at >= 0, `step "${name}"`);
  const from = WORKFLOW.indexOf("run: |\n", at) + "run: |\n".length;
  const lines = [];
  for (const line of WORKFLOW.slice(from).split("\n")) {
    if (line.trim() !== "" && !line.startsWith("          ")) break;
    lines.push(line.slice(10));
  }
  return lines.join("\n");
}

test("PS-1 one concurrency group per pull request, a push cancels only its own PR's older run", () => {
  assert.match(WORKFLOW, /^concurrency:\n  group: evidence-fusion-preview-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n  cancel-in-progress: true\n/m);
  assert.doesNotMatch(WORKFLOW, /group: evidence-fusion-preview\n/, "the shared group (one pending run for every PR) is gone");
});

test("PS-2 the required check keeps its job names, runs on every pull request and reads run states (actions: read)", () => {
  assert.match(WORKFLOW, /^jobs:\n  changes:\n/m);
  assert.match(WORKFLOW, /^  preview-e2e:\n    needs: changes\n/m);
  assert.match(WORKFLOW, /^on:\n  pull_request:\n  workflow_dispatch:\n/m, "no path filter: preview-e2e reports on every PR");
  assert.match(WORKFLOW, /^permissions:\n  contents: read\n(?:  #[^\n]*\n)*  actions: read\n/m);
  assert.match(WORKFLOW, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

test("PS-3 the slot step: stale only when the holder's run is completed or gone; purge only before the deploy, with no consumer", () => {
  const run = stepRun("Take the preview slot and deploy the isolated preview Worker");
  assert.match(run, /completed\|gone\)/, "only completed or gone holders are detached");
  assert.match(run, /else echo unknown; fi/, "an API error is unknown, never stale");
  const deployAt = run.indexOf('npx wrangler deploy --name "$PREVIEW_WORKER_NAME"');
  const purgeAt = run.indexOf("npx wrangler queues purge");
  assert.ok(purgeAt > 0 && deployAt > purgeAt, "the purge comes before the deploy (2026-12-06: a purge after the attach stalled the consumer)");
  assert.equal(run.split("npx wrangler queues purge").length - 1, 1, "one purge");
  const guard = run.lastIndexOf("grep -Eq 'xauusd-ai-preview-[0-9]+'", purgeAt);
  assert.ok(guard > run.indexOf('if [ -n "$BUSY" ]') && guard < purgeAt, "the purge is guarded by a fresh look-up that names no consumer");
  const cleanup = stepRun("Detach preview Queue consumer and delete isolated Worker");
  assert.match(cleanup, /consumer worker remove xauusd-webhook-events-preview "\$PREVIEW_WORKER_NAME"/);
  assert.match(cleanup, /wrangler delete --name "\$PREVIEW_WORKER_NAME"/);
  assert.doesNotMatch(cleanup, /xauusd-ai-preview-\[0-9\]/, "the cleanup never touches another run's Worker");
  assert.match(WORKFLOW, /if: always\(\) && env\.PREVIEW_WORKER_NAME != ''/);
});

/**
 * Runs the slot step with shims. `queue` is the consumer the queue names on each `queues info` call (the last repeats),
 * `runs` the statuses `gh api .../runs/<id>` answers per id in order ("404" or "500" for errors), `deploys` the outcomes
 * of each `wrangler deploy` ("ok" | "11004"). Returns the shims' call log, the exit status and GITHUB_ENV.
 */
function simulate({ queue, runs = {}, deploys = ["ok"], ownRun = "999", dates = null }) {
  const dir = mkdtempSync(join(tmpdir(), "preview-slot-"));
  const bin = join(dir, "bin");
  execFileSync("mkdir", ["-p", bin]);
  const log = join(dir, "calls.log");
  const state = join(dir, "state.json");
  writeFileSync(state, JSON.stringify({ queue, runs, deploys }));
  const counter = (key) => `node -e '
    const fs=require("fs"); const s=JSON.parse(fs.readFileSync(${JSON.stringify(state)},"utf8"));
    s.n=s.n||{}; const k=${key}; const i=s.n[k]=(s.n[k]??-1)+1; fs.writeFileSync(${JSON.stringify(state)},JSON.stringify(s));
    process.stdout.write(String(i));'`;
  writeFileSync(join(bin, "sleep"), `#!/usr/bin/env bash\necho "sleep $*" >> ${log}\n`);
  writeFileSync(join(bin, "npx"), `#!/usr/bin/env bash
echo "npx $*" >> ${log}
if [ "$2 $3" = "queues info" ]; then
  i=$(${counter('"queue"')})
  node -e 'const s=JSON.parse(require("fs").readFileSync(${JSON.stringify(state)},"utf8")); const q=s.queue; const v=q[Math.min('"$i"',q.length-1)]; console.log("Consumers: " + (v || "none"));'
  exit 0
fi
if [ "$2" = "deploy" ]; then
  i=$(${counter('"deploy"')})
  r=$(node -e 'const s=JSON.parse(require("fs").readFileSync(${JSON.stringify(state)},"utf8")); const d=s.deploys; process.stdout.write(d[Math.min('"$i"',d.length-1)]);')
  if [ "$r" = "ok" ]; then echo "Deployed https://preview-${ownRun}.example.workers.dev"; exit 0; fi
  echo "Queue xauusd-webhook-events-preview already has a consumer [code: 11004]"; exit 1
fi
exit 0
`);
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash
echo "gh $*" >> ${log}
id=$(printf '%s' "$2" | grep -Eo '[0-9]+$')
i=$(${counter('"run_" + process.argv[1]')} "$id")
r=$(node -e 'const s=JSON.parse(require("fs").readFileSync(${JSON.stringify(state)},"utf8")); const l=s.runs[process.argv[1]]||["completed"]; process.stdout.write(l[Math.min(+process.argv[2],l.length-1)]);' "$id" "$i")
if [ "$r" = "404" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
if [ "$r" = "500" ]; then echo "gh: Server Error (HTTP 500)" >&2; exit 1; fi
echo "$r"
`);
  const shims = ["sleep", "npx", "gh"];
  if (dates) {
    // `date +%s` answers dates[i] on its i-th call (the last repeats): the 45-minute deadline without waiting for it.
    writeFileSync(state, JSON.stringify({ queue, runs, deploys, dates }));
    writeFileSync(join(bin, "date"), `#!/usr/bin/env bash
i=$(${counter('"date"')})
node -e 'const d=JSON.parse(require("fs").readFileSync(${JSON.stringify(state)},"utf8")).dates; console.log(d[Math.min('"$i"',d.length-1)]);'
`);
    shims.push("date");
  }
  for (const f of shims) chmodSync(join(bin, f), 0o755);
  const script = join(dir, "slot.sh");
  writeFileSync(script, stepRun("Take the preview slot and deploy the isolated preview Worker"));
  const envFile = join(dir, "github_env");
  writeFileSync(envFile, "");
  let status = 0;
  let stderr = "";
  try {
    execFileSync("bash", [script], { env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_RUN_ID: ownRun, GITHUB_REPOSITORY: "owner/repo", GITHUB_ENV: envFile }, stdio: "pipe" });
  } catch (e) { status = e.status ?? 1; stderr = String(e.stderr ?? ""); }
  return { calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [], status, stderr, env: readFileSync(envFile, "utf8") };
}
const idx = (calls, re) => calls.findIndex((c) => re.test(c));

test("PS-4 a live holder is waited for; once its run completed it is detached, the empty queue purged, then this run deploys", () => {
  const held = "xauusd-ai-preview-111";
  const { calls, status, env } = simulate({ queue: [held, held, held, ""], runs: { 111: ["in_progress", "in_progress", "completed"] } });
  assert.equal(status, 0);
  assert.equal(calls.filter((c) => /^sleep 30/.test(c)).length, 2, "two waits while run 111 was in progress");
  const detach = idx(calls, /consumer worker remove xauusd-webhook-events-preview xauusd-ai-preview-111/);
  const deploy = idx(calls, /wrangler deploy --name xauusd-ai-preview-999/);
  const purge = idx(calls, /wrangler queues purge/);
  assert.ok(detach > 0 && purge > detach && deploy > purge, calls.join("\n"));
  assert.equal(calls.filter((c) => /queues purge/.test(c)).length, 1);
  assert.match(env, /PREVIEW_WORKER_NAME=xauusd-ai-preview-999/);
  assert.match(env, /PREVIEW_BASE_URL=https:\/\/preview-999\.example\.workers\.dev/);
});

test("PS-5 an API error is never stale: wait and look again; a 404 (run gone) is stale", () => {
  const err = simulate({ queue: ["xauusd-ai-preview-222"], runs: { 222: ["500", "500", "completed"] } });
  assert.equal(err.status, 0);
  assert.ok(idx(err.calls, /consumer worker remove .* xauusd-ai-preview-222/) > idx(err.calls, /^sleep 30/), "detached only after the waits");
  assert.equal(err.calls.filter((c) => /^sleep 30/.test(c)).length, 2);
  const gone = simulate({ queue: ["xauusd-ai-preview-333"], runs: { 333: ["404"] } });
  assert.equal(gone.status, 0);
  assert.equal(gone.calls.filter((c) => /^sleep 30/.test(c)).length, 0, "a vanished run's Worker is stale at once");
  assert.ok(idx(gone.calls, /wrangler delete --name xauusd-ai-preview-333/) >= 0);
});

const at = (calls, re) => calls.map((c, i) => [c, i]).filter(([c]) => re.test(c)).map(([, i]) => i);

test("PS-6 losing the race (11004): no purge while the winner is attached; after its run, purge, then attach", () => {
  const winner = "xauusd-ai-preview-555";
  const { calls, status } = simulate({ queue: ["", "", winner, winner, ""], runs: { 555: ["in_progress", "completed"] }, deploys: ["11004", "ok"] });
  assert.equal(status, 0);
  const deploys = at(calls, /wrangler deploy --name/);
  const purges = at(calls, /queues purge/);
  const detach = idx(calls, /consumer worker remove .* xauusd-ai-preview-555/);
  assert.equal(deploys.length, 2);
  assert.equal(purges.length, 2, "one purge before each attempt to attach, both with no consumer named");
  assert.ok(purges[0] < deploys[0], "the first purge, before the race was lost");
  assert.ok(purges[1] > detach && purges[1] < deploys[1], "the second only once the winner's run completed and it was detached");
  assert.ok(idx(calls, /^sleep 30/) > deploys[0] && idx(calls, /^sleep 30/) < deploys[1]);
  assert.ok(calls.slice(deploys[1]).every((c) => !/queues purge/.test(c)), "nothing purged once this run is attached");
});

test("PS-9 a consumer that attached after the look-up is never purged: the fresh look-up names it, so no purge", () => {
  const winner = "xauusd-ai-preview-666";
  const { calls, status } = simulate({ queue: ["", winner, winner, winner, ""], runs: { 666: ["in_progress", "completed"] }, deploys: ["11004", "ok"] });
  assert.equal(status, 0);
  const deploys = at(calls, /wrangler deploy --name/);
  const purges = at(calls, /queues purge/);
  assert.equal(purges.length, 1);
  assert.ok(purges[0] > deploys[0] && purges[0] < deploys[1], "no purge while run 666's consumer was attached");
  assert.ok(purges[0] > idx(calls, /consumer worker remove .* xauusd-ai-preview-666/));
});

test("PS-7 this run's own Worker (a re-run of the same run id) never counts as a holder", () => {
  const { calls, status } = simulate({ queue: ["xauusd-ai-preview-999"], ownRun: "999" });
  assert.equal(status, 0);
  assert.equal(idx(calls, /^gh /), -1, "its own run is not looked up");
  assert.equal(idx(calls, /consumer worker remove/), -1);
  assert.equal(idx(calls, /queues purge/), -1, "a consumer is attached (its own): no purge");
});

test("PS-8 a holder still live after 45 minutes fails the step with the slot-busy error; nothing deployed, nothing purged", () => {
  const { calls, status, stderr } = simulate({ queue: ["xauusd-ai-preview-444"], runs: { 444: ["in_progress"] }, dates: [1000, 1000, 1000 + 45 * 60] });
  assert.equal(status, 1);
  assert.match(stderr, /The preview slot stayed busy for 45 minutes/);
  assert.equal(calls.filter((c) => /^sleep 30/.test(c)).length, 1, "one wait before the deadline");
  assert.equal(idx(calls, /consumer worker remove/), -1, "a live holder is never detached");
  assert.equal(idx(calls, /wrangler deploy/), -1);
  assert.equal(idx(calls, /queues purge/), -1);
});
