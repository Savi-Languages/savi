// The navigation shell (SV-22): a sidebar on wide viewports, a bottom bar on
// narrow ones.
//
// Full-bleed episode drill-downs (player / synthesis / takes) render OUTSIDE
// this — they own the whole viewport and their own back affordance. Keeping
// them out is what lets the five pre-SV-22 views carry on unchanged.

import type { ReactNode } from "react";
import ErrorBoundary from "./ErrorBoundary";
import Icon, { type IconName } from "./Icon";
import {
  navigate,
  PAGE_LABELS,
  PAGES,
  type PageId,
  type Route,
} from "../lib/navigation";

interface Props {
  route: Route;
  /** Optional count badge per page (e.g. cards due for review). */
  badges?: Partial<Record<PageId, number>>;
  children: ReactNode;
}

/** Inline SVG rather than an icon dependency — five glyphs, and the emoji the
 *  old topbars used render inconsistently across the three webviews we ship on. */
function PageIcon({ page }: { page: PageId }): ReactNode {
  const common = {
    width: 20,
    height: 20,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (page) {
    case "relisten":
      return (
        <svg {...common}>
          <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
          <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
        </svg>
      );
    case "reading":
      return <svg {...common}><path d="M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Zm0 0v15" /></svg>;
    case "review":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="14" height="14" rx="2" />
          <path d="M7 9h6M7 13h4" />
          <path d="M17 3h4v4" />
        </svg>
      );
    case "media":
      return (
        <svg {...common}>
          <rect x="2" y="4" width="20" height="13" rx="2" />
          <path d="M8 21h8M12 17v4" />
          <path d="m10 8 4.5 2.5-4.5 2.5z" />
        </svg>
      );
    case "stats":
      return (
        <svg {...common}>
          <path d="M3 21h18" />
          <rect x="5" y="12" width="3.5" height="6" rx="1" />
          <rect x="10.25" y="7" width="3.5" height="11" rx="1" />
          <rect x="15.5" y="3" width="3.5" height="15" rx="1" />
        </svg>
      );
    case "settings":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.88 1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.88.34H9a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.88V9a1.7 1.7 0 0 0 1.56 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z" />
        </svg>
      );
  }
}

function Badge({ count }: { count: number }): ReactNode {
  if (count <= 0) return null;
  return (
    <span
      className={
        "ml-auto min-w-5 rounded-full bg-accent px-1.5 py-0.5 text-center " +
        "text-xs font-semibold text-accent-ink tabular-nums"
      }
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

export default function AppShell({ route, badges, children }: Props) {
  const active = route.page;

  const item = (page: PageId, layout: "side" | "bottom"): ReactNode => {
    const isActive = page === active;
    const shared =
      "flex items-center gap-3 rounded-[10px] transition-colors " +
      (isActive
        ? "bg-accent-dim text-accent"
        : "text-muted hover:bg-surface-2 hover:text-text");
    return (
      <button
        key={page}
        type="button"
        // Tabs REPLACE: Android's Back never moves between bottom-tab
        // screens — only drill-downs (show → episode → synthesis) push.
        onClick={() => navigate({ page } as Route, { replace: true })}
        aria-current={isActive ? "page" : undefined}
        className={
          layout === "side"
            ? `${shared} w-full px-3 py-2.5 text-left text-[15px]`
            : `${shared} min-h-[52px] flex-1 flex-col justify-center ` +
              `gap-0.5 px-1 text-[11px]`
        }
      >
        <Icon name={PAGE_ICONS[page]} />
        <span className={layout === "bottom" ? "leading-none" : undefined}>
          {PAGE_LABELS[page]}
        </span>
        {layout === "side" && <Badge count={badges?.[page] ?? 0} />}
      </button>
    );
  };

  return (
    <div className="flex h-[100dvh] flex-col bg-bg text-text md:flex-row">
      {/* Sidebar — wide viewports only. */}
      <nav
        aria-label="Main"
        className={
          "hidden w-56 shrink-0 flex-col gap-1 border-r border-border " +
          "bg-surface p-3 md:flex"
        }
      >
        <div className="px-3 pb-3 pt-2 text-lg font-semibold tracking-tight">
          savi
        </div>
        {PAGES.map((p) => item(p, "side"))}
      </nav>

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {/* Keyed on the route so navigating away from a broken page clears the
            error rather than stranding the user on it. */}
        <ErrorBoundary resetKey={route.page}>{children}</ErrorBoundary>
      </main>

      {/* Bottom bar — narrow viewports. The safe-area inset matters on iOS,
          where the home indicator would otherwise sit on top of the labels. */}
      <nav
        aria-label="Main"
        className={
          "flex shrink-0 items-stretch gap-1 border-t border-border " +
          "bg-surface px-2 pt-1 " +
          "pb-[max(0.25rem,env(safe-area-inset-bottom))] md:hidden"
        }
      >
        {PAGES.map((p) => item(p, "bottom"))}
      </nav>
    </div>
  );
}
