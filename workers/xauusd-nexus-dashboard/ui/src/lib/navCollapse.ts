// N1 (owner 2026-12-05, "setuju", then "tetap di bawah command"; the doc "Nexus navigation: canonical menu, groups and
// tabs", Collapse behaviour): the sidebar's collapsible groups. Pure, no React: which groups are open, the header's
// words, and the browser-kept choice (a per-viewer convenience: localStorage, read and written under try/catch, and the
// sidebar renders the defaults without it).

/** The browser key of the viewer's open/closed choices ({ [group title]: boolean }). */
export const NAV_GROUPS_KEY = "nexus.navGroups";

export type NavGroupLike = { title: string; defaultOpen?: boolean; items: { key: string; soon?: boolean }[] };
export type NavChoices = Record<string, boolean>;

/** Does the group hold the page on screen (`current`: the route key, "" for the War Room)? */
export const holdsCurrent = (g: NavGroupLike, current: string): boolean => g.items.some((i) => !i.soon && i.key === current);

/**
 * Is the group open: always when it holds the current page (the page on screen is never hidden), else the viewer's
 * choice, else the group's default (Command and Execution open, the rest closed).
 */
export function groupOpen(g: NavGroupLike, current: string, choices: NavChoices): boolean {
  if (holdsCurrent(g, current)) return true;
  const c = choices[g.title];
  return typeof c === "boolean" ? c : g.defaultOpen === true;
}

/** The choices after a header click: the group flips from what is shown; the current page's group stays as it is. */
export function toggleGroup(g: NavGroupLike, current: string, choices: NavChoices): NavChoices {
  if (holdsCurrent(g, current)) return choices;
  return { ...choices, [g.title]: !groupOpen(g, current, choices) };
}

/** The header's words: the title, and while closed its item count ("Technical · 7"). */
export const groupHeader = (g: NavGroupLike, open: boolean): string => (open ? g.title : `${g.title} · ${g.items.length}`);

/** The stored choices, or {} when absent, unreadable or not an object of booleans. */
export function parseChoices(raw: string | null | undefined): NavChoices {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([, b]) => typeof b === "boolean")) as NavChoices;
  } catch { return {}; }
}

export function readChoices(): NavChoices {
  try { return parseChoices(localStorage.getItem(NAV_GROUPS_KEY)); } catch { return {}; }
}

export function writeChoices(choices: NavChoices): void {
  try { localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(choices)); } catch { /* per-viewer convenience only */ }
}
