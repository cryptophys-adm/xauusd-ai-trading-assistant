import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { STATE_WORD, ageText, tickerOf, type Ticker } from "../lib/ticker";

const fmt = (v: number, d = 2) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (v: number, d = 2) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmt(Math.abs(v), d)}`;
const STATE_TONE = { live: "text-cyan-300", delayed: "text-amber-300", closed: "text-slate-400", none: "text-slate-500" } as const;
const DOT = { live: "bg-cyan-400", delayed: "bg-amber-400", closed: "bg-slate-500", none: "bg-slate-600" } as const;

/** Pure: the ticker's title (its tooltip): source, the bar it reads and its age. */
export function tickerTitle(t: Ticker): string {
  if (t.state === "none") return "XAUUSD: no price yet (GET /api/ohlcv M5)";
  const at = t.closeMs != null ? new Date(t.closeMs).toISOString().slice(11, 16) : "—";
  return `XAUUSD, last closed 5m bar ${at} UTC · ${STATE_WORD[t.state]} · ${ageText(t.ageMs)} ago · source ${t.source ?? "unknown"} · change since the day's open (17:00 New York)`;
}

/**
 * N1-C: the XAUUSD price in the header (lib/ticker.ts). Desktop: price, change and percent, the state word and the
 * age; phone (`compact`): price and percent with the state dot. Bull up, bear down (the direction tokens, price direction only); a short
 * flash and arrow when a new price arrives. Without data: "—", never an error in the header.
 */
export function PriceTicker({ t, compact = false }: { t: Ticker; compact?: boolean }) {
  const [flash, setFlash] = useState<0 | 1 | -1>(0);
  const prev = useRef<number | null>(t.price);
  useEffect(() => {
    if (t.price != null && prev.current != null && t.price !== prev.current) {
      setFlash(t.price > prev.current ? 1 : -1);
      const id = window.setTimeout(() => setFlash(0), 1200);
      prev.current = t.price;
      return () => window.clearTimeout(id);
    }
    prev.current = t.price;
  }, [t.price]);
  const tone = t.dir > 0 ? "text-bull" : t.dir < 0 ? "text-bear" : "text-slate-300";
  const arrow = t.dir > 0 ? "▲" : t.dir < 0 ? "▼" : "";
  return (
    <div role="group" aria-label="XAUUSD price" title={tickerTitle(t)} data-ticker={t.state}
      className={clsx("mono flex min-h-[40px] min-w-0 items-center gap-2 rounded-lg border border-white/10 px-3 text-[12px] transition-colors",
        flash === 1 && "bg-bull-fill/10", flash === -1 && "bg-bear-fill/10")}>
      <span className="text-slate-400">XAUUSD</span>
      <span className="font-semibold text-slate-100">{t.price != null ? fmt(t.price) : "—"}</span>
      {t.change != null && t.pct != null ? (
        <span className={clsx("whitespace-nowrap", tone)}>
          {arrow && <span aria-hidden="true">{arrow} </span>}
          {compact ? `${signed(t.pct)}%` : `${signed(t.change)} ${signed(t.pct)}%`}
        </span>
      ) : null}
      <span className={clsx("inline-block h-[7px] w-[7px] shrink-0 rounded-full", DOT[t.state])} aria-hidden="true" />
      {compact ? <span className="sr-only">{STATE_WORD[t.state]}</span> : (
        <span className={clsx("whitespace-nowrap", STATE_TONE[t.state])}>
          {STATE_WORD[t.state]}{t.state !== "none" && <span className="text-slate-500"> · {ageText(t.ageMs)}</span>}
        </span>
      )}
    </div>
  );
}

/** The ticker as the header shows it: the shared body at the header's clock. */
export function tickerAt(body: unknown, now: number): Ticker { return tickerOf(body, now); }
