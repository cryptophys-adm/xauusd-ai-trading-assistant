import { useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { ChevronDown, LogOut, UserRound, Users } from "lucide-react";
import { SIGN_OUT_PATH, SWITCH_ACCOUNT_PATH, roleWord, type Role } from "../lib/access";

/**
 * N1-B: the account menu, in the header (top right), at the foot of the sidebar and in the phone menu. It names the
 * role only ("Owner", "Viewer"; never an email or an Access subject) and offers Switch account and Sign out, both plain
 * links to the Access logout of this app (lib/access.ts): leaving the page closes every poll, socket and stream.
 */
export function AccountMenu({ role, variant, initialOpen = false }: { role: Role; variant: "header" | "sidebar" | "mobile"; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const word = roleWord(role);
  const up = variant === "sidebar";
  const item = "flex min-h-[44px] items-center gap-2.5 rounded-md px-3 text-[13px] font-medium text-slate-300 hover:bg-white/5 hover:text-white sm:min-h-[36px]";
  return (
    <div ref={box} className={clsx("relative", variant !== "header" && "w-full")} data-account-menu={variant}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-controls={id}
        className={clsx("flex items-center gap-2 rounded-lg border border-white/10 bg-white/4 text-slate-200 hover:text-white",
          variant === "header" ? "h-[40px] px-3 text-[12px]" : "min-h-[44px] w-full px-3 text-[13px]")}>
        <UserRound className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        <span className="font-semibold">{word}</span>
        <ChevronDown className={clsx("ml-auto h-3.5 w-3.5 shrink-0 text-slate-500 transition", open && "rotate-180")} aria-hidden="true" />
      </button>
      {open ? (
        <div id={id} role="menu" aria-label="Account"
          className={clsx("z-40 flex flex-col gap-0.5 rounded-lg border border-white/10 bg-obsidian-panel p-1.5 shadow-lg",
            variant === "header" ? "absolute right-0 top-[46px] w-56" : up ? "absolute bottom-[52px] left-0 w-full" : "mt-1.5 w-full")}>
          <div className="px-3 pb-1 pt-1.5 text-[11px] font-medium text-muted">Signed in as {word === "Checking" ? "…" : word.toLowerCase()}</div>
          <a role="menuitem" href={SWITCH_ACCOUNT_PATH} className={item}><Users className="h-4 w-4 text-slate-500" aria-hidden="true" />Switch account</a>
          <a role="menuitem" href={SIGN_OUT_PATH} className={item}><LogOut className="h-4 w-4 text-slate-500" aria-hidden="true" />Sign out</a>
        </div>
      ) : null}
    </div>
  );
}
