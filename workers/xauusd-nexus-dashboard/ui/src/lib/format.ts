export const fmt = (v: unknown): string =>
  v === undefined || v === null ? "—" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v);

export function ago(iso?: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function listOf(body: any, key: string): any[] {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body[key])) return body[key];
  return [];
}

export function navigate(hash: string) { window.location.hash = hash; }

export function pct(x?: number | null): string {
  return x == null || !Number.isFinite(x) ? "—" : `${Math.round(x * 100)}%`;
}

export function utc(iso?: string | null): string {
  if (!iso) return "—";
  return String(iso).replace("T", " ").slice(0, 16) + " UTC";
}

/** "OANDA:XAUUSD:60:<open ms>" as the bar's open time in UTC. */
export function candleWhen(key?: string | null): string {
  const ms = Number(String(key ?? "").split(":").pop());
  return Number.isFinite(ms) && ms > 0 ? utc(new Date(ms).toISOString()) : String(key ?? "—");
}

const TF_WORD: Record<string, string> = { "1": "1m", "5": "5m", "15": "15m", "60": "1H", "240": "4H", "1D": "D1", D: "D1", "1440": "D1" };
const two = (n: number) => String(n).padStart(2, "0");

/**
 * An id as the page shows it, never with the feed or venue it was keyed by (owner rule: no broker name on screen).
 * A decision or bar key ("decision:<FEED>:<SYMBOL>:15:<open ms>", "<FEED>:<SYMBOL>:60:<open ms>") is its chart and its
 * bar's time: "15m · 12-11 14:00 UTC · 21:00 GMT+7". Any other id loses a feed-and-symbol prefix.
 */
export function idLabel(id?: string | null): string {
  const parts = String(id ?? "").split(":").filter(Boolean);
  if (parts[0] === "decision") parts.shift();
  if (!parts.length) return "—";
  const ms = Number(parts[parts.length - 1]);
  if (parts.length >= 2 && Number.isFinite(ms) && ms > 1e11) {
    const tf = parts[parts.length - 2], d = new Date(ms), g = new Date(ms + 7 * 3_600_000);
    return `${TF_WORD[tf] ?? tf} · ${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC · ${two(g.getUTCHours())}:${two(g.getUTCMinutes())} GMT+7`;
  }
  // Any other id: drop a "<FEED>:<SYMBOL>:" prefix (the symbol a six-letter pair), keep the rest as it is.
  const sym = parts.findIndex((p) => /^[A-Z]{6}$/.test(p));
  return (sym >= 0 ? parts.slice(sym + 1) : parts).join(":") || "—";
}

/**
 * Text as the page shows it, without the venue a symbol is keyed by (owner rule: no broker or venue name on screen):
 * "OANDA:XAUUSD" → "XAUUSD", "TVC:DXY|4h" → "DXY|4h", "…/OANDA:XAUUSD:15:<ms>" → "…/XAUUSD:15:<ms>". Only a
 * "<VENUE>:" prefix right before a symbol (three capitals or more) goes; the rest of the text stays as it is.
 */
export function noVenue(s?: string | null): string {
  return String(s ?? "").replace(/\b[A-Z][A-Z0-9_]*:(?=[A-Z][A-Z0-9]{2,}\b)/g, "");
}

/**
 * A link target from data that may be rendered as a link: http or https only (the filter News.tsx uses), so a
 * `javascript:` or `data:` url in a headline is shown as plain text (owner's audit, 2026-12-15).
 */
export const isHttpUrl = (u: unknown): u is string => typeof u === "string" && /^https?:\/\//.test(u);

/** Trading and system acronyms that stay in capitals in a label made from a key (codes as written). */
const ACRONYMS = new Set(["atr", "mfe", "mae", "sl", "tp", "tv", "ev", "r", "pf", "dd", "ema", "vwap", "poc", "vah", "val", "kww", "utc", "ea", "id"]);

/**
 * A snake_case key as a sentence-case label: "mfe_r" → "MFE R", "entry_shift_atr" → "Entry shift ATR",
 * "tp_moves" → "TP moves". Acronyms (also with a number: "tp1", "ema114") and timeframes ("h1", "m15") stay in
 * capitals, since .tbl th, .label, .chip and .eyebrow no longer upper-case their text.
 */
export function humanKey(k: string): string {
  const words = String(k).replace(/_/g, " ").split(" ").map((w) => {
    const m = /^([a-z]+)(\d*)$/i.exec(w);
    if (!m) return w;
    const head = m[1].toLowerCase();
    return ACRONYMS.has(head) || (m[2] && /^[mhdw]$/.test(head)) ? w.toUpperCase() : w;
  });
  return words.join(" ").replace(/^./, (c) => c.toUpperCase());
}
