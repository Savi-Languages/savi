import { DeviceCapture, type CaptureRenderer } from "../views/AddToSoak";
import DiscoverPage from "../views/DiscoverPage";
import MorePage from "../views/MorePage";
import HomePage from "../views/HomePage";
import { goBack, navigate, routeToPath, useRoute } from "../lib/navigation";
import AppShell from "../views/AppShell";
import EpisodeList from "../views/EpisodeList";
import EpisodeResolver from "../views/EpisodeResolver";

import RelistenPage from "../views/RelistenPage";
import ReviewPage from "../views/ReviewPage";
import ReadingShowsPage from "../views/ReadingShowsPage";
import ReadingPage, { useReadingLibraryState } from "../views/ReadingPage";

import SettingsPage from "../views/SettingsPage";
import StatsPage from "../views/StatsPage";
import type { ComponentProps, ReactNode } from "react";

interface AppRouteContentOptions {
  route: ReturnType<typeof useRoute>;
  mountHost(host: HTMLDivElement | null): void;
  scrollPositions: Map<string, number>;
  showSearch: [string, (query: string) => void];
  readingLibrary: ReturnType<typeof useReadingLibraryState>;
  email: string | undefined;
  listening: ComponentProps<typeof SettingsPage>["listening"];
  pack: ReactNode;
  mobileCapture: CaptureRenderer | undefined;
  mobile: boolean | undefined;
  onSignOut: (() => void) | undefined;
  openExternal: ((url: string) => void) | undefined;
}

export function renderAppRouteContent({
  route,
  mountHost,
  scrollPositions,
  showSearch,
  readingLibrary,
  email,
  listening,
  pack,
  mobileCapture,
  mobile,
  onSignOut,
  openExternal,
}: AppRouteContentOptions) {
  return (
    <DeviceCapture.Provider value={mobileCapture}>
      <AppShell
        key={route.page}
        route={route}
        mountHost={mountHost}
        scrollPositions={scrollPositions}
      >
        {route.page === "home" && <HomePage />}
        {route.page === "media" && (
          <DiscoverPage picks={route.picks} tab={route.tab} />
        )}
        {/* A show or episode URL whose data isn't loaded yet (a reload /
            restored tab). Keyed by the URL, so a pending "missing" fallback
            timer for one can never fire against another after a quick
            popstate. Rendered in place, not returned early: the persistent
            player must stay mounted. */}
        {route.page === "relisten" &&
          ("pendingEpisode" in route || "pendingShow" in route) && (
            <EpisodeResolver key={routeToPath(route)} pending={route} />
          )}
        {route.page === "relisten" &&
          !("pendingEpisode" in route || "pendingShow" in route) &&
          ("showKey" in route ? (
            <EpisodeList
              showKey={route.showKey}
              onBack={goBack}
              onOpen={(episode, episodeQueue) =>
                navigate({
                  page: "relisten",
                  episode,
                  view: "player",
                  showKey: route.showKey,
                  episodeQueue,
                })
              }
              onOpenTakes={(episode) =>
                navigate({
                  page: "relisten",
                  episode,
                  view: "takes",
                  showKey: route.showKey,
                })
              }
            />
          ) : (
            <RelistenPage
              search={showSearch}
              onOpenShow={(showKey) => navigate({ page: "relisten", showKey })}
            />
          ))}

        {route.page === "reading" &&
          (route.shows ? (
            <ReadingShowsPage
              showKey={route.showKey}
              pendingShow={route.pendingShow}
              search={showSearch}
            />
          ) : (
            <ReadingPage
              {...readingLibrary}
              downloads={route.downloads}
              details={route.downloads || readingLibrary.details}
              setDetails={(next) => {
                if (route.downloads)
                  navigate({ page: "reading" }, { replace: true });
                readingLibrary.setDetails(next);
              }}
            />
          ))}
        {route.page === "review" && <ReviewPage />}

        {route.page === "stats" && (
          <StatsPage
            tab={route.tab ?? "time"}
            browse={route.browse}
            bucket={route.bucket}
          />
        )}
        {route.page === "settings" && route.more && <MorePage email={email} />}
        {route.page === "settings" && !route.more && (
          <SettingsPage
            email={email}
            privacyOnly={route.privacy}
            drive={route.drive}
            background={route.background}
            languagePack={pack}
            listening={listening}
            mobileCapture={mobileCapture?.()}
            mobile={mobile}
            onSignOut={onSignOut}
            openExternal={openExternal}
          />
        )}
      </AppShell>
    </DeviceCapture.Provider>
  );
}
