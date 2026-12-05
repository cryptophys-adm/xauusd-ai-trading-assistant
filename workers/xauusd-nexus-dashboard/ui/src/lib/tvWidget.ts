// N1-C (owner 2026-12-05, relayed: "header tickernya live aja dari TVC trading view widget, seperti di cta"): the header
// quote is TradingView's own embed widget, as the CTA site builds it: an iframe served by TradingView's widget host whose
// settings ride in the URL fragment as JSON. The page runs no TradingView script and none of our APIs' prices reach the
// header: the widget's data is display-only, TradingView's, with their attribution kept beside it.

/** The only third-party frame origin of the Nexus UI. */
export const TV_WIDGET_ORIGIN = "https://www.tradingview-widget.com";
/** The gold symbol as CTA shows it. */
export const XAU_SYMBOL = "OANDA:XAUUSD";
/** The macro row of the ticker tape (the owner's "TVC": TradingView's own index series). */
export const TAPE_SYMBOLS = Object.freeze([
  { proName: XAU_SYMBOL, title: "XAUUSD" },
  { proName: "TVC:DXY", title: "DXY" },
  { proName: "TVC:US10Y", title: "US10Y" },
  { proName: "TVC:USOIL", title: "WTI" }
]);
/** TradingView's attribution, as CTA keeps it. */
export const TV_ATTRIBUTION = { href: "https://www.tradingview.com/symbols/XAUUSD/?exchange=OANDA", text: "XAUUSD quote by TradingView" };

export type TvWidgetKind = "single-quote" | "ticker-tape";

/**
 * Pure: the widget iframe's URL: `${TV_WIDGET_ORIGIN}/embed-widget/<kind>/?locale=en#<settings JSON, URI-encoded>`, with
 * `page-uri` set to the page's host (and path), as TradingView's embed script builds it (its single-quote script, read 2026-12-05). Settings keys are emitted in a
 * fixed order so the URL is stable (the iframe never reloads on a re-render).
 */
export function tvWidgetUrl(kind: TvWidgetKind, settings: Record<string, unknown>, pageUri: string): string {
  // As TradingView's embed script: `locale` in the query only (never the fragment), every other setting and page-uri in it.
  const { locale: _locale, ...rest } = settings;
  const all = { ...rest, "page-uri": pageUri };
  return `${TV_WIDGET_ORIGIN}/embed-widget/${kind}/?locale=en#${encodeURIComponent(JSON.stringify(all))}`;
}

/**
 * Pure: the single-quote widget for XAUUSD (dark, transparent). Its card is QUOTE_FRAME_PX tall with the quote in the top
 * QUOTE_SHOWN_PX (logo, symbol, price, change, TradingView's mark), so the header shows that band of it.
 */
export const singleQuoteUrl = (pageUri: string): string =>
  tvWidgetUrl("single-quote", { symbol: XAU_SYMBOL, width: "100%", colorTheme: "dark", isTransparent: true }, pageUri);
export const QUOTE_FRAME_PX = 126;
export const QUOTE_SHOWN_PX = 60;

/**
 * Pure: the ticker-tape widget, XAUUSD first then DXY, US10Y and WTI (TVC series). Not in the header: the free widget
 * answers TVC:DXY and TVC:US10Y with its error mark (seen 2026-12-05); kept for the owner's choice.
 */
export const tickerTapeUrl = (pageUri: string): string =>
  tvWidgetUrl("ticker-tape", { symbols: TAPE_SYMBOLS, showSymbolLogo: false, isTransparent: true, displayMode: "adaptive", colorTheme: "dark" }, pageUri);

/** The page-uri TradingView's script would send: the host and path of this page, no query or fragment. */
export function pageUriOf(loc: { host?: string; pathname?: string } | null | undefined): string {
  const host = loc?.host || "nexus";
  const path = loc?.pathname || "/";
  return `${host}${path}`;
}
