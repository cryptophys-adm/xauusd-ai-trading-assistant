import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCw } from "lucide-react";

/** The fallback's words: what happened and what to do, never the error itself or its stack (owner's audit, 2026-12-15). */
export const PAGE_ERROR_TITLE = "This page hit an error";
export const PAGE_ERROR_BODY = "The rest of Nexus still works. Reload the page, or open another page from the menu.";

/** The safe panel shown in place of a page that threw while rendering. */
export function PageErrorPanel({ onReload }: { onReload?: () => void }) {
  return (
    <div className="mx-auto max-w-[1680px] px-3 py-4 sm:px-6">
      <div role="alert" data-page-error className="glass-inner p-4">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-late"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />{PAGE_ERROR_TITLE}</div>
        <p className="mt-1.5 text-[12px] text-fg-2">{PAGE_ERROR_BODY}</p>
        <button type="button" onClick={onReload ?? (() => window.location.reload())} className="btn mt-3"><RotateCw className="h-3.5 w-3.5" aria-hidden="true" />Reload</button>
      </div>
    </div>
  );
}

/**
 * Page-level error boundary (owner's audit, 2026-12-15): a page that throws while rendering shows PageErrorPanel
 * instead of blanking the whole app; the shell and its navigation stay. It resets when `resetKey` (the path and hash:
 * another page or tab) changes, so moving on renders the new page again.
 */
export class PageBoundary extends Component<{ resetKey: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // For the console only; the page shows no error text and no stack.
    console.error("Nexus page error", error, info.componentStack);
  }
  componentDidUpdate(prev: { resetKey: string }): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }
  render(): ReactNode {
    return this.state.failed ? <PageErrorPanel /> : this.props.children;
  }
}
