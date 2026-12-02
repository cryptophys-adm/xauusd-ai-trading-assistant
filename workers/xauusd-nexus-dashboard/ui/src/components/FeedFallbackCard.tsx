import { useCallback, useEffect, useState } from "react";
import { RadioTower } from "lucide-react";
import { Dot, Hint } from "./ui";
import { useMarket } from "../lib/market";
import { feedCardOf, type FeedFallback } from "../lib/feedMode";

/**
 * The data source card with the MT5 fallback switch (owner 2026-11-11: "possible kita sediakan menu toggle data source
 * di war room"; the owner switches it). Since TV-exit #2 (FEED_PRIMARY mt5) the broker's MT5 bars are the primary feed;
 * the switch still gates the broker's bars ("off" stops them, market-data-ingestion/src/mt5-fallback.mjs). TV6b (#758):
 * the title is "Data source", since MT5 is no longer only the fallback; VAL1's states are unchanged. Read and changed
 * through Omega's API (Cloudflare Access; a person, same origin, a reason); every change is audited and
 * sent to Telegram. Shows only what the server reports ("—" when it is not known).
 * VAL1: the first lines follow the latest decision's feed label (lib/feedMode.ts): "mt5" is MT5 as the primary feed
 * (ok, no fallback words), "mt5_executor" the degraded case (late); any other label keeps #706's card.
 */
async function call(path: string, method = "GET", body?: unknown): Promise<FeedFallback & { ok?: boolean; error?: string }> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

const hhmm = (iso?: string | null) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString().slice(11, 16) + " UTC" : "—");
const age = (s?: number) => (typeof s === "number" ? (s < 120 ? `${s}s` : s < 7200 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`) : "—");

export default function FeedFallbackCard() {
  const { engine } = useMarket();
  const [state, setState] = useState<FeedFallback | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setState(await call("/omega/api/feed-fallback")); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, [load]);

  const submit = async (mode: "auto" | "off", reason: string): Promise<boolean> => {
    try { await call("/omega/api/feed-fallback", "POST", { mode, reason }); await load(); return true; }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
  };
  return <FeedFallbackView state={state} error={error} feed={engine?.feed ?? null} onSubmit={submit} />;
}

/** Pure but for the switch's form: the card over one fallback state and the latest decision's feed label. */
export function FeedFallbackView({ state, error = null, feed = null, onSubmit }: { state: FeedFallback | null; error?: string | null; feed?: unknown; onSubmit?: (mode: "auto" | "off", reason: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const on = state?.mode === "auto";
  const next = on ? "off" : "auto";
  const card = feedCardOf(state, feed);
  const submit = async () => {
    if (!reason.trim() || !onSubmit) return;
    setBusy(true);
    try { if (await onSubmit(next, reason.trim())) { setEditing(false); setReason(""); } }
    finally { setBusy(false); }
  };

  return (
    <div className="glass p-4">
      <div className="panel-title mb-2 flex items-center gap-2"><RadioTower className="h-3 w-3 text-cyan-300" />Data source</div>
      {state ? (
        <div className="space-y-1.5 text-[11.5px]" data-feed-mode={card.mode}>
          <div className="flex items-center gap-2">
            <Dot tone={card.tone} pulse={card.pulse} />
            <span className="text-slate-100">{card.line}</span>
            {card.hint ? <Hint text={card.hint} /> : null}
          </div>
          {card.why ? (
            <div className="text-amber-200/90" aria-label={card.mode === "degraded" ? "Why the feed is degraded" : "Why the fallback runs"}>
              {card.why}
            </div>
          ) : null}
          <div className="text-slate-400">
            Fallback switch: <b className={on ? "text-ok" : "text-off"}>{on ? "ON" : "OFF"}</b>
            {state.mode_source === "owner" ? <span> · set {hhmm(state.set_at)}{state.reason ? ` — ${state.reason}` : ""}</span> : <span> · default</span>}
          </div>
          <div className="text-slate-500">Broker corpus: {state.corpus ? `last bar ${age(state.corpus.age_s)} ago` : "—"}</div>
          {state.can_control ? (
            editing ? (
              <div className="mt-2 space-y-1.5">
                <input
                  className="w-full rounded-sm border border-white/10 bg-black/30 px-2 py-1 text-[11.5px] text-slate-100 outline-hidden focus:border-cyan-400/50"
                  placeholder={`Reason to switch ${next === "auto" ? "ON" : "OFF"}`}
                  value={reason}
                  maxLength={200}
                  onChange={(e) => setReason(e.target.value)}
                />
                <div className="flex gap-2">
                  <button className="rounded-sm bg-cyan-500/20 px-2 py-1 text-[11px] text-cyan-200 disabled:opacity-40" disabled={busy || !reason.trim()} onClick={submit}>
                    {busy ? "Saving…" : `Switch ${next === "auto" ? "ON" : "OFF"}`}
                  </button>
                  <button className="rounded-sm px-2 py-1 text-[11px] text-slate-400" onClick={() => { setEditing(false); setReason(""); }}>Cancel</button>
                </div>
              </div>
            ) : (
              <button className="mt-1 rounded-sm border border-white/10 px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-400/40" onClick={() => setEditing(true)}>
                {on ? "Switch fallback OFF…" : "Switch fallback ON…"}
              </button>
            )
          ) : null}
        </div>
      ) : (
        <div className="text-[11.5px] text-slate-500">{error ? `Unavailable (${error})` : "—"}</div>
      )}
      {state && error ? <div className="mt-1 text-[10.5px] text-fault">{error}</div> : null}
    </div>
  );
}
