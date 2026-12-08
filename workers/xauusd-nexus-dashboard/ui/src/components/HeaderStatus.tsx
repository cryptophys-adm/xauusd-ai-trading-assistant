import { useSyncExternalStore, type MouseEvent } from "react";
import clsx from "clsx";
import { clockParts, type Cell, type OmegaCell, type Tone } from "../lib/headerStatus";

/** Tone classes: cyan ok, amber late, red fault, grey off. Green stays for bullish only, so the header never uses it. */
const TEXT: Record<Tone, string> = { ok: "text-cyan-300", late: "text-amber-300", fault: "text-red-400", off: "text-slate-400" };
const DOT: Record<Tone, string> = { ok: "border-cyan-400 bg-cyan-400", late: "border-amber-400 bg-amber-400", fault: "border-red-500 bg-red-500", off: "border-slate-400 bg-slate-400" };

function StatusDot({ tone, filled = true }: { tone: Tone; filled?: boolean }) {
  return <span aria-hidden="true" className={clsx("inline-block h-[7px] w-[7px] shrink-0 rounded-full border-[1.5px]", DOT[tone], !filled && "bg-transparent")} />;
}

/** One clock for the strip and the phone row: a single one-second interval while anything shows it. */
const listeners = new Set<() => void>();
let tick = Date.now();
let timer: number | undefined;
function subscribe(fn: () => void) {
  listeners.add(fn);
  if (timer === undefined) timer = window.setInterval(() => { tick = Date.now(); listeners.forEach((l) => l()); }, 1000);
  return () => { listeners.delete(fn); if (!listeners.size && timer !== undefined) { window.clearInterval(timer); timer = undefined; } };
}
export function useNow() {
  return new Date(useSyncExternalStore(subscribe, () => tick));
}

type Nav = (e: MouseEvent<HTMLAnchorElement>, href: string) => void;
const cellCls = "flex min-h-[40px] items-center gap-2 px-3.5 transition hover:bg-white/5 hover:text-white";
const divider = "border-l border-white/10";

/** Desktop (sm and up): one strip of three cells, room, Omega, clock. */
// N1-B: `omega` is null for anyone but the confirmed owner (lib/access.ts): no Omega cell, no link, no status read.
export function StatusStrip({ room, omega, omegaActive, navigate }: { room: Cell; omega: OmegaCell | null; omegaActive: boolean; navigate: Nav }) {
  const c = clockParts(useNow());
  return (
    <div className="mono flex items-stretch overflow-hidden rounded-lg border border-white/10 text-[12px]">
      <a href="/#/" onClick={(e) => navigate(e, "/#/")} title={room.title} className={cellCls}>
        <span className="text-slate-400">15m</span>
        <StatusDot tone={room.tone} />
        <span className={clsx("font-semibold", TEXT[room.tone])}>{room.code}</span>
        {room.detail && <span className="text-slate-300">{room.detail}</span>}
      </a>
      {omega && <a href="/#/omega" onClick={(e) => navigate(e, "/#/omega")} title={omega.title} aria-current={omegaActive ? "page" : undefined}
        className={clsx(cellCls, divider, omegaActive && "bg-cyan-400/10")}>
        <span className="text-slate-400">Omega</span>
        <StatusDot tone={omega.tone} filled={omega.filled} />
        <span className={clsx("font-semibold", omega.code === "READY" ? "text-slate-100" : TEXT[omega.tone])}>{omega.code}</span>
        {omega.positions != null && <span className="text-slate-300">{omega.positions} pos</span>}
        {omega.broker && <span className="max-w-40 truncate text-slate-400">{omega.broker}</span>}
      </a>}
      <div className={clsx("flex min-h-[40px] items-center gap-2.5 px-3.5", divider)}>
        <span><span className="font-medium text-slate-100">{c.utc}</span> <span className="text-slate-400">UTC</span></span>
        <span><span className="text-slate-300">{c.local}</span> <span className="text-slate-400">{c.zone}</span></span>
      </div>
    </div>
  );
}

/** Phone (below sm): the same three cells as a row under the logo, in short codes. */
const SHORT: Record<string, string> = { OFFLINE: "OFF", CLOSED: "CLSD", READY: "RDY", "NO BRIDGE": "NO BR", ARMED: "ARM", KILLED: "KILL", PAUSED: "PAUS" };
export function StatusRow({ room, omega, omegaActive, navigate }: { room: Cell; omega: OmegaCell | null; omegaActive: boolean; navigate: Nav }) {
  const c = clockParts(useNow());
  const roomCode = room.code === "BEHIND" ? `LATE${room.detail ? ` ${room.detail}` : ""}` : SHORT[room.code] ?? room.code;
  const cell = "flex min-h-[44px] items-center justify-center gap-1.5";
  return (
    <div className={clsx("mono grid border-t border-white/10 text-[12px] sm:hidden", omega ? "grid-cols-3" : "grid-cols-2")}>
      <a href="/#/" onClick={(e) => navigate(e, "/#/")} title={room.title} className={cell}>
        <span className="text-slate-400">15m</span>
        <StatusDot tone={room.tone} />
        <span className={clsx("font-semibold", TEXT[room.tone])}>{roomCode}</span>
      </a>
      {omega && <a href="/#/omega" onClick={(e) => navigate(e, "/#/omega")} title={omega.title} aria-current={omegaActive ? "page" : undefined}
        className={clsx(cell, divider, omegaActive && "bg-cyan-400/10")}>
        <span className="text-slate-400">Ω</span>
        <StatusDot tone={omega.tone} filled={omega.filled} />
        <span className={clsx("font-semibold", omega.code === "READY" ? "text-slate-100" : TEXT[omega.tone])}>{SHORT[omega.code] ?? omega.code}</span>
        {omega.positions != null && <span className="text-slate-300">{omega.positions}</span>}
      </a>}
      <div className={clsx(cell, divider)} title={`${c.utc} UTC, ${c.local} ${c.zone}`}>
        <span className="font-medium text-slate-100">{c.utcShort}Z</span>
        <span className="text-slate-400">{c.local}</span>
      </div>
    </div>
  );
}
