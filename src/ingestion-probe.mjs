// The News Worker's /health probe for GET /api/status (the orchestrator 2026-12-16, option 4). 549 of 562 probes in a day
// answered in 10-20 ms; the four "not answering" were 5-second timeouts inside one minute, so a timeout now says so and
// is tried once more within the same budget. A real error (refused, not JSON) stays "unreachable".

export const INGEST_PROBE_BUDGET_MS = 5000;
/** The first attempt's share of the budget, so a retry still has time. */
export const INGEST_PROBE_FIRST_MS = 3000;
const MIN_RETRY_MS = 250;

const timedOut = (e) => e?.name === "TimeoutError" || e?.name === "AbortError";

/**
 * The parsed /health answer, or { error: "timeout" } when every attempt timed out, or { error: "unreachable" } on any
 * other failure. At most two attempts: the first with INGEST_PROBE_FIRST_MS, the retry with what is left of the budget
 * (only when at least MIN_RETRY_MS is left). Never throws.
 */
export async function probeIngestion(url, { fetcher, budgetMs = INGEST_PROBE_BUDGET_MS, firstMs = INGEST_PROBE_FIRST_MS, clock = Date.now, timeoutSignal = (ms) => AbortSignal.timeout(ms) } = {}) {
  const start = clock();
  let error = "unreachable";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const left = budgetMs - (clock() - start);
    if (attempt > 1 && left < MIN_RETRY_MS) break;
    const ms = attempt === 1 ? Math.min(firstMs, budgetMs) : left;
    try {
      const r = await fetcher(url, { signal: timeoutSignal(ms) });
      return await r.json();
    } catch (e) {
      error = timedOut(e) ? "timeout" : "unreachable";
    }
  }
  return { error };
}
