// The News Worker status probe (the orchestrator 2026-12-16, option 4): a timeout is reported as { error: "timeout" } after
// one retry within the same 5-second budget; a real error stays { error: "unreachable" }; System status says "slow to
// answer" on a timeout and "not answering" otherwise.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { probeIngestion, INGEST_PROBE_BUDGET_MS, INGEST_PROBE_FIRST_MS } from "../src/ingestion-probe.mjs";

const URL_ = "https://news.example.test/health";
const OK = { status: "ok", provider: "RSS/GDELT" };
const timeoutError = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
// A fake clock: each attempt "takes" the given ms.
function harness(steps) {
  let t = 0;
  const calls = [];
  return {
    calls,
    clock: () => t,
    timeoutSignal: (ms) => ({ ms }),
    fetcher: async (url, init) => {
      const step = steps[calls.length];
      calls.push({ url, ms: init.signal.ms });
      t += step.takes ?? 0;
      if (step.throws) throw step.throws();
      return { json: async () => { if (step.badJson) throw new SyntaxError("Unexpected token"); return step.body; } };
    }
  };
}

test("IP-1 the budget: 5 s in all, the first attempt 3 s, the retry what is left", () => {
  assert.equal(INGEST_PROBE_BUDGET_MS, 5000);
  assert.equal(INGEST_PROBE_FIRST_MS, 3000);
});

test("IP-2 an answer on the first attempt: the /health body, one call", async () => {
  const h = harness([{ takes: 15, body: OK }]);
  assert.deepEqual(await probeIngestion(URL_, h), OK);
  assert.deepEqual(h.calls, [{ url: URL_, ms: 3000 }]);
});

test("IP-3 a timeout, then an answer: the body; the retry gets the 2 s left", async () => {
  const h = harness([{ takes: 3000, throws: timeoutError }, { takes: 12, body: OK }]);
  assert.deepEqual(await probeIngestion(URL_, h), OK);
  assert.deepEqual(h.calls.map((c) => c.ms), [3000, 2000]);
});

test("IP-4 two timeouts: { error: \"timeout\" }; an AbortError counts as a timeout too", async () => {
  assert.deepEqual(await probeIngestion(URL_, harness([{ takes: 3000, throws: timeoutError }, { takes: 2000, throws: timeoutError }])), { error: "timeout" });
  const abort = () => Object.assign(new Error("aborted"), { name: "AbortError" });
  assert.deepEqual(await probeIngestion(URL_, harness([{ takes: 3000, throws: abort }, { takes: 2000, throws: abort }])), { error: "timeout" });
});

test("IP-5 a real error stays unreachable: refused twice, or a body that is not JSON; the last attempt's kind is reported", async () => {
  const refused = () => new TypeError("fetch failed");
  assert.deepEqual(await probeIngestion(URL_, harness([{ throws: refused }, { throws: refused }])), { error: "unreachable" });
  assert.deepEqual(await probeIngestion(URL_, harness([{ badJson: true }, { badJson: true }])), { error: "unreachable" });
  assert.deepEqual(await probeIngestion(URL_, harness([{ takes: 3000, throws: timeoutError }, { throws: refused }])), { error: "unreachable" });
  assert.deepEqual(await probeIngestion(URL_, harness([{ throws: refused }, { takes: 4000, throws: timeoutError }])), { error: "timeout" });
});

test("IP-6 no retry once less than 250 ms of the budget is left", async () => {
  const h = harness([{ takes: 4800, throws: timeoutError }, { body: OK }]);
  assert.deepEqual(await probeIngestion(URL_, h), { error: "timeout" });
  assert.equal(h.calls.length, 1);
});

test("IP-7 /api/status uses the probe for the same host and path; no other fetch is added", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(src, /probeIngestion\(asText\(env\.INGEST_URL \|\| "https:\/\/news\.cryptophys\.work"\)\.replace\(\/\\\/\+\$\/, ""\) \+ "\/health", \{ fetcher: \(u, init\) => fetch\(u, init\) \}\)/);
  assert.doesNotMatch(src, /\/health", \{ signal: AbortSignal\.timeout\(5000\) \}/, "the old single 5-second fetch is gone");
});

// System status (Nexus UI lib/health.ts).
const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const NO_UI_DEPS = ["esbuild", "react"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
async function lib() {
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], write: false, logLevel: "silent",
    stdin: { contents: 'export { healthItems } from "./src/lib/health";', resolveDir: UI, loader: "ts" }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  return m.exports;
}

test("IP-8 System status: a timeout reads \"slow to answer\" (late), a real error \"not answering\" (fault), an answer as before", { skip: NO_UI_DEPS }, async () => {
  const { healthItems } = await lib();
  const row = (ingestion_worker) => healthItems({ ai_worker: { status: "ok" }, ingestion_worker }, null, Date.parse("2026-11-25T10:00:00Z")).find((i) => i.key === "news");
  assert.deepEqual([row({ error: "timeout" }).tone, row({ error: "timeout" }).detail], ["late", "slow to answer"]);
  assert.deepEqual([row({ error: "unreachable" }).tone, row({ error: "unreachable" }).detail], ["fault", "not answering"]);
  assert.deepEqual([row({}).tone, row({}).detail], ["fault", "not answering"]);
  const ok = row({ status: "ok", provider: "RSS/GDELT", last_scheduled_ingest: { status: "ok", checked_at: "2026-11-25T09:40:00Z" } });
  assert.equal(ok.tone, "ok");
  assert.match(ok.detail, /^provider RSS\/GDELT · last hourly pull ok/);
});
