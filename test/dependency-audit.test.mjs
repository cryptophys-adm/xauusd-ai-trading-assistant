// The dependency-audit gate (orchestrator 2026-12-02): `npm audit --json` exits 1 on any advisory, so under the runner's
// `bash -e -o pipefail` a moderate-only report ended the job before the jq checks ran. Pins on
// .github/workflows/dependency-audit.yml and a simulation of its step with a local `npm` shim (no network, no registry).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORKFLOW = readFileSync(new URL("../.github/workflows/dependency-audit.yml", import.meta.url), "utf8");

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

const RUN = stepRun("npm audit (high and critical)");

const report = (vulns, entries = {}) => JSON.stringify({
  vulnerabilities: entries,
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0, ...vulns } },
});
const MODERATE = report({ moderate: 1, total: 1 }, { "@stablelib/ed25519": { severity: "moderate" } });
const HIGH = report({ high: 1, total: 1 }, { "example-high": { severity: "high" } });

/**
 * Runs the step as the runner does (`bash --noprofile --norc -eo pipefail`) with an `npm` shim: `npm install` succeeds,
 * `npm audit --json` prints `audit` and exits `auditExit` (npm exits 1 whenever it reports any advisory).
 */
function simulate({ audit, auditExit }) {
  const dir = mkdtempSync(join(tmpdir(), "dep-audit-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(join(dir, "workers/xauusd-nexus-dashboard/ui"), { recursive: true });
  writeFileSync(join(dir, "audit.json"), audit);
  writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash
if [ "$1" = audit ]; then cat "${join(dir, "audit.json")}"; exit ${auditExit}; fi
exit 0
`);
  chmodSync(join(bin, "npm"), 0o755);
  const summary = join(dir, "summary.md");
  writeFileSync(join(dir, "step.sh"), RUN);
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", join(dir, "step.sh")], {
    cwd: dir,
    env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: summary },
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout, summary: readFileSync(summary, "utf8") };
}

test("DA-1 the audit capture tolerates npm audit's nonzero exit; the jq checks decide", () => {
  assert.match(RUN, /out="\$\(cd "\$dir" && npm audit --json 2>\/dev\/null\)" \|\| true\n/);
  assert.match(RUN, /if ! jq -e '\.metadata\.vulnerabilities'/, "no report still fails");
  assert.match(RUN, /if \[ "\$high" != "0" \] \|\| \[ "\$critical" != "0" \]; then/, "high or critical still fails");
  assert.match(RUN, /exit "\$failed"\s*$/);
});

test("DA-2 a moderate-only report (npm exit 1) passes and stays in the summary", () => {
  const r = simulate({ audit: MODERATE, auditExit: 1 });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.summary, /\| repository root \| \{[^|]*"moderate":1[^|]*\} \|/);
  assert.match(r.summary, /\| Nexus UI \| \{[^|]*"moderate":1[^|]*\} \|/);
  assert.doesNotMatch(r.stdout, /::error::/);
});

test("DA-3 a high report (npm exit 1) fails and names the package", () => {
  const r = simulate({ audit: HIGH, auditExit: 1 });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error::repository root: 1 high and 0 critical npm advisories\./);
  assert.match(r.summary, /- example-high: high/);
});

test("DA-4 an audit with no report fails, never an empty pass", () => {
  const r = simulate({ audit: "npm ERR! network", auditExit: 1 });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error::repository root: npm audit gave no report\./);
  assert.match(r.summary, /\| Nexus UI \| no report \|/);
});

test("DA-5 a clean report (npm exit 0) passes", () => {
  const r = simulate({ audit: report({}), auditExit: 0 });
  assert.equal(r.status, 0, r.stdout);
});
