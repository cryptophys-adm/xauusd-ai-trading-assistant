import { useState } from "react";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { useConfirm } from "./ConfirmDialog";
import { FS_PATH, FS_POLL_MS, canChange, confirmText, postBody, postSwitch, switchesOf, type Change, type SwitchRow } from "../lib/featureSwitches";
import { homeKeys } from "../lib/switchHomes";
import { ConfirmBody, SwitchRowView, type RowStatus } from "../pages/Switches";

// A page's own switch card (owner 2026-12-11, relayed: "pindahkan semua feature switch ke masing-masing kartu, kecuali
// master switch tetap di setting"): the rows lib/switchHomes.ts gives this page, drawn exactly as on System › Master
// Switch (SwitchRowView: label and key, the control, the source chip, the reset, the ⓘ tooltip), changed through the same
// confirm (confirmText: the era, mode-evidence and typed emergency-stop lines) and the one write, postSwitch, then read
// again. Controls only when viewer.can_control, never on a read-only row; a viewer sees the values.

const noop = () => {};

export type SwitchCardViewProps = {
  d: any; keys: readonly string[]; title?: string; id?: string;
  status?: Record<string, RowStatus>; open?: string | null; onTip?: (key: string) => void; onChange?: (r: SwitchRow, c: Change) => void;
};

/** Pure (the render check's view): the card over one GET body, the rows in `keys` order; nothing while unread. */
export function SwitchCardView({ d, keys, title = "Switches", id = "switches", status = {}, open = null, onTip = noop, onChange = noop }: SwitchCardViewProps) {
  const sw = switchesOf(d);
  const rows = keys.map((k) => sw.rows.find((r) => r.key === k)).filter((r): r is SwitchRow => r != null);
  const read = d != null && typeof d === "object" && Array.isArray(d.switches);
  return (
    <section aria-labelledby={`${id}-title`} className="glass relative min-w-0 px-3.5 pb-1.5 pt-3 hover:z-20 focus-within:z-20 sm:px-4 sm:pt-3.5" data-switch-card={keys.join(",")}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${id}-title`} className="panel-title">{title}</h2>
        {read && !sw.canControl ? <span className="mono text-[11px] text-muted" title="viewer.can_control is false: the owner alone changes a switch.">read only</span> : null}
      </div>
      {!read
        ? <div className="py-2 text-[12px] text-muted">switches not read <a href="/#/switches" className="ml-2 text-[11px] text-cyan-300/80 hover:underline">Open Master Switch</a></div>
        : rows.length === 0
          ? <p className="py-2 text-[12px] text-muted">not a switch yet</p>
          : rows.map((r) => <SwitchRowView key={r.key} r={r} canControl={sw.canControl} open={open === r.key} status={status[r.key]} onTip={onTip} onChange={onChange} />)}
    </section>
  );
}

/** The live card: its own poll of the switch store's GET, the shared confirm, postSwitch, a fresh read. `fs` holds a payload still. */
export default function SwitchCard({ page, card, title, id, fs }: { page: string; card?: string; title?: string; id?: string; fs?: unknown }) {
  const held = fs !== undefined;
  const poll = usePoll(() => (held ? Promise.resolve(fs) : get(FS_PATH)), held ? 0 : FS_POLL_MS);
  const d = held ? fs : poll.data;
  const [confirm, dialog] = useConfirm();
  const [status, setStatus] = useState<Record<string, RowStatus>>({});
  const [open, setOpen] = useState<string | null>(null);
  const change = async (r: SwitchRow, c: Change) => {
    if (!canChange(r, switchesOf(d).canControl)) return;
    const t = confirmText(r, c);
    const ok = await confirm({ title: t.title, tone: t.tone, confirmLabel: t.confirmLabel, typed: t.typed ?? undefined, body: <ConfirmBody t={t} /> });
    if (!ok) return;
    setStatus((s) => ({ ...s, [r.key]: { phase: "saving" } }));
    const res = await postSwitch(postBody(r, c));
    if (!res.ok) { setStatus((s) => ({ ...s, [r.key]: { phase: "failed", error: res.error } })); return; }
    setStatus((s) => ({ ...s, [r.key]: { phase: "saved", at: Date.now(), changed: res.changed, era: r.era_switch } }));
    await poll.refresh();
  };
  return (
    <>
      <SwitchCardView d={d} keys={homeKeys(page, card)} title={title} id={id} status={status} open={open} onTip={(k) => setOpen((o) => (o === k ? null : k))} onChange={change} />
      {dialog}
    </>
  );
}
