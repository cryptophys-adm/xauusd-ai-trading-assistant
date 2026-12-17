import { Lock } from "lucide-react";
import { SIGN_OUT_PATH, SWITCH_ACCOUNT_PATH, type Role } from "../lib/access";

/**
 * N1-B: what #/omega, /omega/ and #/gating (and Athena's three pages, owner 2026-12-17) show to anyone but the confirmed owner (lib/access.ts, fail closed). It
 * renders in place of the page, so none of the page's reads (the Omega overview, push, stream, deals; /api/gating) is
 * ever sent from a viewer's browser. While the owner check is in flight it shows "Checking access" and still reads
 * nothing.
 */
export function OwnerOnly({ role, page, group = "Execution" }: { role: Role; page: string; group?: string }) {
  const checking = role === "checking";
  return (
    <div className="mx-auto flex max-w-[1680px] flex-col gap-4 px-3 py-3 sm:px-6 sm:py-5">
      <div className="text-[12px] text-muted">{group} › {page}</div>
      <section className="glass max-w-xl rounded-xl border border-white/10 p-5" aria-live="polite" data-owner-only={checking ? "checking" : "denied"}>
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg">
          <Lock className="h-[18px] w-[18px] text-cyan-300" aria-hidden="true" />{checking ? "Checking access" : "Owner only"}
        </h1>
        {checking ? (
          <p className="mt-2 text-[14px] text-fg-2">Confirming the owner sign-in before anything on this page loads.</p>
        ) : (
          <>
            <p className="mt-2 text-[14px] text-fg-2">{page} is for the owner. You are signed in as a viewer, so nothing on this page loads.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <a href="/#/" className="inline-flex min-h-[44px] items-center rounded-lg border border-cyan-400/40 bg-cyan-400/10 px-4 text-[13px] font-semibold text-white hover:bg-cyan-400/15 sm:min-h-[36px]">Back to War Room</a>
              <a href={SWITCH_ACCOUNT_PATH} className="inline-flex min-h-[44px] items-center rounded-lg border border-white/10 px-4 text-[13px] font-medium text-slate-300 hover:text-white sm:min-h-[36px]">Switch account</a>
              <a href={SIGN_OUT_PATH} className="inline-flex min-h-[44px] items-center rounded-lg border border-white/10 px-4 text-[13px] font-medium text-slate-300 hover:text-white sm:min-h-[36px]">Sign out</a>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
