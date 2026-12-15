import { memo, useMemo } from "react";
import clsx from "clsx";
import { QUOTE_FRAME_PX, QUOTE_SHOWN_PX, pageUriOf, singleQuoteUrl, tickerTapeUrl } from "../lib/tvWidget";

/**
 * N1-C: TradingView's widget in the sticky header (lib/tvWidget.ts), mounted once by AppShell so hash navigation never
 * reloads it. `kind` "quote" is the XAUUSD single quote, "tape" the ticker tape (XAUUSD, DXY, US10Y, WTI). The frame
 * has a fixed box, so a widget that fails to load leaves the header as it is. No caption under it (N1c, owner 2026-12-06:
 * TradingView's mark, the logo inside the shown band, is the attribution). Display only: the frame's data never
 * reaches the page.
 */
export const TvQuote = memo(function TvQuote({ kind = "quote", className }: { kind?: "quote" | "tape"; className?: string }) {
  const src = useMemo(() => {
    const uri = typeof window === "undefined" ? "nexus/" : pageUriOf(window.location);
    return kind === "tape" ? tickerTapeUrl(uri) : singleQuoteUrl(uri);
  }, [kind]);
  return (
    <div className={clsx("flex min-w-0 flex-col items-stretch", className)} data-tv-widget={kind}>
      {/* The frame's color-scheme is "light", as the widget document's: with the page's dark scheme (its meta resolves
          "normal" to dark too) Chromium paints an opaque white backdrop
          behind the transparent widget. The quote card is cropped to its top band (lib/tvWidget.ts QUOTE_SHOWN_PX). */}
      <div className={clsx("relative isolate overflow-hidden rounded-lg border border-white/10", kind === "tape" ? "h-[46px] w-full" : "w-[300px] max-w-full")}
        style={kind === "tape" ? { contain: "layout paint" } : { height: QUOTE_SHOWN_PX, contain: "layout paint" }}>
        <iframe src={src} title={kind === "tape" ? "XAUUSD, DXY, US10Y and WTI quotes by TradingView" : "XAUUSD quote by TradingView"}
          className="block w-full border-0 bg-transparent" style={{ colorScheme: "light", height: kind === "tape" ? 46 : QUOTE_FRAME_PX }}
          scrolling="no" loading="eager" referrerPolicy="strict-origin-when-cross-origin" />
      </div>
    </div>
  );
});
