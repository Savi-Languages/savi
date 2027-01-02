import Wordmark from "../brand/Wordmark";
import LibrarySearch from "./LibrarySearch";
import ReadingDialog from "./ReadingDialog";
import AddToSoak from "./AddToSoak";
import ProgressSyncPanel from "./ProgressSyncPanel";
import { ReadingRepository } from "../lib/readingRepository";
import { langName, useAppLang } from "../lib/appLang";
import { useState, useMemo } from "react";
import { Glyph } from "../coast/studio/Glyph";
import "../coast/shell.css";
// The navigation shell (SV-22): a sidebar on wide viewports, a bottom bar on
// narrow ones.
//
// Full-bleed episode drill-downs (player / synthesis / takes) render OUTSIDE
// this — they own the whole viewport and their own back affordance. Keeping
// them out is what lets the five pre-SV-22 views carry on unchanged.

import { useLayoutEffect, useRef, type ReactNode } from "react";
import ErrorBoundary from "./ErrorBoundary";
import Icon from "./Icon";
import {
  navigate,
  sharedPageOrigin,
  routeToPath,
  PAGE_LABELS,
  PAGES,
  type PageId,
  type Route,
} from "../lib/navigation";

interface Props {
  route: Route;
  scrollPositions?: Map<string, number>;
  /** Optional count badge per page (e.g. cards due for review). */
  badges?: Partial<Record<PageId, number>>;
  children: ReactNode;
  mountHost?: (node: HTMLDivElement | null) => void;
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

export default function AppShell({
  route,
  scrollPositions,
  badges,
  children,
  mountHost,
}: Props) {
  const [panel, setPanel] = useState("");
  const lang = useAppLang();
  const repository = useMemo(
    () => (panel === "Import" ? new ReadingRepository() : null),
    [panel],
  );
  const close = () => setPanel("");
  const practice =
    route.page === "review" &&
    (route.section === "immersion" ||
      route.section === "chat" ||
      route.section === "scene-history");
  const active =
    route.page === "reading" && route.downloads
      ? (sharedPageOrigin()?.tab ?? "relisten")
      : route.page === "settings" && route.drive
        ? (sharedPageOrigin()?.tab ?? "settings")
        : route.page === "reading"
          ? "relisten"
          : route.page;
  const main = useRef<HTMLElement>(null);
  const path = routeToPath(route);
  useLayoutEffect(() => {
    const el = main.current;
    if (!el) return;
    const previous = scrollPositions?.get(path) ?? 0;
    const restore = () => {
      el.scrollTop = previous;
      const focused = el.querySelector<HTMLElement>(
        "[data-scroll-anchor]:focus",
      );
      if (focused) {
        // A book can move into Continue reading. A persistent Back button
        // should leave the list at its saved offset.
        focused.scrollIntoView({ block: "nearest", inline: "nearest" });
        return true;
      }
      return el.scrollTop >= previous - 1;
    };
    // A returning shelf can mount before its rows arrive. Wait until they
    // fit the saved offset, but let any new gesture take control immediately.
    let observer: MutationObserver | undefined;
    function stopRestoring() {
      observer?.disconnect();
      observer = undefined;
    }
    const remember = () => {
      if (!observer && scrollPositions) {
        if (el.scrollTop) scrollPositions.set(path, el.scrollTop);
        else scrollPositions.delete(path);
      }
    };
    if (!restore()) {
      observer = new MutationObserver(() => {
        if (restore()) stopRestoring();
      });
      observer.observe(el, { childList: true, subtree: true });
      el.addEventListener("pointerdown", stopRestoring);
      el.addEventListener("wheel", stopRestoring, { passive: true });
      el.addEventListener("keydown", stopRestoring);
    }
    el.addEventListener("scroll", remember, { passive: true });
    el.addEventListener("click", remember, true);
    return () => {
      stopRestoring();
      el.removeEventListener("click", remember, true);
      el.removeEventListener("scroll", remember);
      el.removeEventListener("pointerdown", stopRestoring);
      el.removeEventListener("wheel", stopRestoring);
      el.removeEventListener("keydown", stopRestoring);
    };
  }, [path, scrollPositions]);
  const bottomNav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = bottomNav.current;
    if (!nav) return;
    const labels = Array.from(nav.querySelectorAll("button > span"));
    const layout = () => {
      if (!nav.clientWidth || !labels.length) return;
      const style = getComputedStyle(nav);
      const available =
        nav.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      const gap = parseFloat(style.columnGap) || 0;
      const button = getComputedStyle(labels[0].parentElement!);
      const widest =
        Math.max(
          ...labels.map((label) => label.getBoundingClientRect().width),
        ) +
        parseFloat(button.paddingLeft) +
        parseFloat(button.paddingRight);
      // The Android text size can double without changing viewport width.
      // Keep every destination visible, in balanced rows with whole labels.
      const columns =
        [PAGES.length, 3, 2, 1].find(
          (n) => n * widest + (n - 1) * gap <= available,
        ) ?? 1;
      nav.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
    };
    layout();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(layout);
    observer.observe(nav);
    for (const label of labels) observer.observe(label);
    return () => observer.disconnect();
  }, []);

  const glyphs = {
    home: "Home",
    relisten: "Library",
    reading: "Library",
    review: "Review",
    stats: "Stats",
    settings: "More",
    media: "Discover",
  } as const;
  const item = (page: PageId, layout: "side" | "bottom"): ReactNode => {
    const isActive = page === active && !(layout === "side" && practice);
    const shared =
      "flex items-center gap-3 rounded-[10px] transition-colors " +
      (isActive
        ? "bg-accent-dim text-accent"
        : "text-muted hover:bg-surface-2 hover:text-text");
    return (
      <button
        key={page}
        title={
          layout === "side"
            ? page === "media"
              ? "Discover"
              : PAGE_LABELS[page]
            : undefined
        }
        type="button"
        // Tabs REPLACE: Android's Back never moves between bottom-tab
        // screens — only drill-downs (show → episode → synthesis) push.
        onClick={() =>
          navigate(
            page === "settings" && layout === "bottom"
              ? { page, more: true }
              : page === "media"
                ? { page, picks: true }
                : ({ page } as Route),
            { replace: true },
          )
        }
        aria-current={isActive ? "page" : undefined}
        className={
          layout === "side"
            ? `${shared} w-full shrink-0 px-3 py-2.5 text-left text-[15px]`
            : `${shared} min-h-[52px] min-w-0 flex-col justify-center ` +
              `gap-0.5 px-1 text-[11px]`
        }
      >
        {layout === "bottom" ? (
          <i aria-hidden="true">
            <Glyph name={glyphs[page]} />
          </i>
        ) : (
          <Glyph name={page === "settings" ? "Settings" : glyphs[page]} />
        )}
        <span
          className={
            layout === "bottom" ? "whitespace-nowrap leading-none" : undefined
          }
        >
          {page === "settings" && layout === "bottom" ? (
            <>
              More<span className="sr-only"> settings</span>
            </>
          ) : page === "media" ? (
            "Discover"
          ) : (
            PAGE_LABELS[page]
          )}
        </span>
        {layout === "side" && <Badge count={badges?.[page] ?? 0} />}
      </button>
    );
  };

  return (
    <div className="coast-shell flex h-[100dvh] flex-col md:flex-row">
      {/* Sidebar — wide viewports only. */}
      <nav
        aria-label="Main"
        className={
          "hidden w-56 shrink-0 flex-col gap-1 border-r border-border " +
          "overflow-y-auto overscroll-contain bg-surface p-3 md:flex"
        }
      >
        <div className="coast-brand">
          <Wordmark />
        </div>
        <button
          title="Import"
          className="desk-import"
          onClick={() => setPanel("Import")}
        >
          <Glyph name="Add" />
          <span>Import</span>
        </button>
        {PAGES.filter((p) => p !== "settings").map((p) => item(p, "side"))}
        <small className="desk-explore">Explore</small>

        <button
          title="Practice"
          className="desk-practice"
          aria-current={practice ? "page" : undefined}
          onClick={() => navigate({ page: "review", section: "immersion" })}
        >
          <svg
            width="20"
            height="20"
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          >
            <path
              d={
                "M15 11H8l-4 3V5a2 2 0 0 1 " +
                "2-2h9a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2Z"
              }
            />
            <path d="M9 14v2a2 2 0 0 0 2 2h6l4 3V10a2 2 0 0 0-2-2" />
          </svg>
          <span>Practice</span>
        </button>
        <div className="grow" />
        {item("settings", "side")}
        <button
          title="Progress sync"
          className="desk-user"
          onClick={() => setPanel("Progress sync")}
        >
          <b>{lang.toUpperCase()}</b>
          <span>
            Progress sync<small>{langName(lang)}</small>
          </span>
        </button>
      </nav>

      {repository && (
        <AddToSoak
          repository={repository}
          lang={lang}
          onClose={close}
          onAdded={(bookId) => {
            close();
            navigate({ page: "reading", bookId });
          }}
        />
      )}
      {panel && !repository && (
        <ReadingDialog title={panel} onClose={close}>
          {panel === "Search" ? (
            <LibrarySearch close={close} />
          ) : (
            <ProgressSyncPanel />
          )}
        </ReadingDialog>
      )}
      <main
        ref={main}
        className={
          "relative min-h-0 min-w-0 flex-1 overflow-y-auto " +
          "overscroll-contain"
        }
      >
        <div className="desk-tools">
          <button onClick={() => setPanel("Search")}>
            <Glyph name="Find" />
            Search
          </button>
          <button
            aria-label="Progress sync"
            onClick={() => setPanel("Progress sync")}
          >
            <Icon name="cloud" />
          </button>
        </div>
        {/* Keyed on the route so navigating away from a broken page clears the
            error rather than stranding the user on it. */}
        <ErrorBoundary resetKey={route.page}>{children}</ErrorBoundary>
      </main>
      <div
        className="coast-dock"
        data-testid="now-playing-dock"
        ref={mountHost}
      />

      {/* Bottom bar — narrow viewports. The safe-area inset matters on iOS,
          where the home indicator would otherwise sit on top of the labels. */}
      <nav
        aria-label="Main"
        ref={bottomNav}
        className={
          "grid shrink-0 grid-cols-5 items-stretch gap-1 " +
          "border-t border-border bg-surface px-2 pt-1 " +
          "pb-[max(0.25rem,env(safe-area-inset-bottom))] md:hidden"
        }
      >
        {PAGES.map((p) => item(p, "bottom"))}
      </nav>
    </div>
  );
}
