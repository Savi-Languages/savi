// The navigation shell (SV-22): a sidebar on wide viewports, a bottom bar on
// narrow ones.
//
// The persistent player keeps the same dock parent on full-bleed routes.
// Navigation and page content are hidden/unmounted there; the player itself
// stays mounted while taking over the viewport.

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
  /**
   * Persistent audio controls that reserve their own row instead of covering
   * page content.
   */
  nowPlaying?: ReactNode;
  /** Hide navigation without moving the persistent player to another parent. */
  fullBleed?: boolean;
  children: ReactNode;
}

/** The nav glyph for each page — see `Icon` for why these are inline SVG. */
const PAGE_ICONS: Record<PageId, IconName> = {
  relisten: "headphones",
  reading: "book",
  review: "review",
  media: "media",
  stats: "stats",
  settings: "settings",
};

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

export default function AppShell({
  route,
  badges,
  nowPlaying,
  children,
  fullBleed = false,
}: Props) {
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
    <div
      className={
        fullBleed
          ? "contents"
          : "flex h-[100dvh] flex-col bg-bg text-text md:flex-row " +
            "pt-[var(--shell-safe-area-top,env(safe-area-inset-top))]"
      }
    >
      {/* Sidebar — wide viewports only. */}
      <nav
        aria-label="Main"
        className={
          fullBleed
            ? "hidden"
            : "hidden w-56 shrink-0 flex-col gap-1 border-r border-border " +
              "bg-surface p-3 md:flex"
        }
      >
        <div className="px-3 pb-3 pt-2 text-lg font-semibold tracking-tight">
          savi
        </div>
        {PAGES.map((p) => item(p, "side"))}
      </nav>

      <div
        className={
          fullBleed ? "contents" : "flex min-h-0 min-w-0 flex-1 flex-col"
        }
      >
        <main
          key={route.page}
          className={
            fullBleed ? "hidden" : "min-h-0 min-w-0 flex-1 overflow-y-auto"
          }
        >
          {/* Keyed on the route so navigating away from a broken page
          clears the
              error rather than stranding the user on it. */}
          <ErrorBoundary resetKey={route.page}>
            {!fullBleed && children}
          </ErrorBoundary>
        </main>

        {nowPlaying && (
          <div
            data-testid="now-playing-dock"
            className={fullBleed ? "contents" : "shrink-0"}
          >
            {nowPlaying}
          </div>
        )}

        {/* Bottom bar — narrow viewports. The safe-area inset matters on iOS,
            where the home indicator would otherwise sit on top of the
            labels. */}
        <nav
          aria-label="Main"
          className={
            fullBleed
              ? "hidden"
              : "flex shrink-0 items-stretch gap-1 border-t border-border " +
                "bg-surface px-2 pt-1 " +
                "pb-[max(0.25rem,env(safe-area-inset-bottom))] md:hidden"
          }
        >
          {PAGES.map((p) => item(p, "bottom"))}
        </nav>
      </div>
    </div>
  );
}
