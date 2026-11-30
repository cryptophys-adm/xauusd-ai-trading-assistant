// Worker entry module. Kept separate from index.mjs so unit tests can import
// index.mjs under Node without the `cloudflare:workers` runtime module.
import { WorkerEntrypoint } from "cloudflare:workers";
import worker, { runNewsPull } from "./index.mjs";
import { shadowItemsSince } from "./news-sources.mjs";

/**
 * RPC-only news pull for the AI Worker (Service Binding with entrypoint
 * "NewsIngestionService", binding NEWS_INGESTION). Same result as POST /pull,
 * without exposing or sharing INGEST_SECRET.
 */
export class NewsIngestionService extends WorkerEntrypoint {
  async pull(options = {}) {
    return runNewsPull(this.env, this.ctx, { forceRefresh: options?.forceRefresh === true });
  }
  /** Measurement phase B (2026-11-17): the shadow's and TradingView's headlines of the last hours (read-only). */
  async shadowItems(options = {}) {
    return shadowItemsSince(this.env, options?.hours ?? 24);
  }
}

export default worker;
