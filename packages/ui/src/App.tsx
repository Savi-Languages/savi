import { PlaybackDock } from "./views/MiniPlayer";
import { clearPageSnapshots } from "./lib/usePageSnapshot";
import { DeviceCapture, type CaptureRenderer } from "./views/AddToSoak";
import DiscoverPage from "./views/DiscoverPage";
import MorePage from "./views/MorePage";
import "./lib/appearance";
import { clearRelistenCatalog } from "./lib/relistenCatalog";
import { startProgressSync } from "./lib/accountProgress";
import HomePage from "./views/HomePage";
import LanguagePack, { type LanguagePackClient } from "./views/LanguagePack";
import { drainVocabularyRetirements } from "./lib/reviewRetirement";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  resetAnkiKnowledgeStatus,
  startAnkiKnowledgeSync,
} from "./lib/ankiKnowledge";
import { useAppLang } from "./lib/appLang";
import { drainSoon } from "./lib/instances";
import { playerIdentity, type LibraryEpisode } from "./lib/driveLibrary";
import {
  buildContinuousPlaybackQueue,
  continuousShowKey,
  currentShowPlaybackQueue,
  nextContinuousEpisode,
} from "./lib/continuousPlaybackQueue";
import {
  episodeNeighbors,
  goBack,
  isEpisodeView,
  isReadingDocument,
  navigate,
  routeToPath,
  useRoute,
} from "./lib/navigation";
import { episodeLabel } from "./lib/episodeDisplay";
import { bumpLibrary } from "./lib/libraryRevision";
import {
  clearNowPlaying,
  getNowPlaying,
  refreshNowPlayingAfterTakeChange,
  setNowPlaying,
  useNowPlaying,
} from "./lib/nowPlaying";
import { ShowLibraryProvider, useShowLibrary } from "./lib/showLibrary";
import { PlaybackHandoff } from "./lib/playbackHandoff";
import AppShell from "./views/AppShell";
import EpisodeList from "./views/EpisodeList";
import EpisodeResolver from "./views/EpisodeResolver";
import PlayerView from "./views/PlayerView";
import RelistenPage from "./views/RelistenPage";
import ReviewPage from "./views/ReviewPage";
import ReadingShowsPage from "./views/ReadingShowsPage";
import ReadingPage, { useReadingLibraryState } from "./views/ReadingPage";
import ReaderView from "./views/ReaderView";
import SettingsPage from "./views/SettingsPage";
import StatsPage from "./views/StatsPage";
import SynthesisView from "./views/SynthesisView";
import TakesView from "./views/TakesView";

interface Props {
  /** Stable Supabase user id used to isolate current audio on this device. */
  accountId: string;
  mobileCapture?: CaptureRenderer;
  languagePacks?: LanguagePackClient;
  listening?: import("./views/BackgroundListening").ListeningControl;
  email?: string;
  mobile?: boolean;
  onSignOut?(): void;
  openExternal?(url: string): void;
}

function AppContent({
  accountId,
  email,
  languagePacks,
  listening,
  onSignOut,
  openExternal,
  mobile,
  mobileCapture,
}: Props) {
  const route = useRoute();
  const lang = useAppLang();
  const scrollPositions = useMemo(() => new Map<string, number>(), [lang]);
  const showSearch = useState("");
  const readingLibrary = useReadingLibraryState(
    route.page === "reading" || route.page === "relisten",
  );

  useEffect(startProgressSync, []);

  const persistedOwner = useNowPlaying(accountId);
  const signedIn = useRef(false);
  useLayoutEffect(() => {
    signedIn.current = true;
    return () => {
      signedIn.current = false;
    };
  }, []);
  const library = useShowLibrary();
  const continuousQueue = useMemo(
    () => buildContinuousPlaybackQueue(library.episodes),
    [library.episodes],
  );

  useEffect(() => {
    void drainVocabularyRetirements(true).catch(() => {});
    drainSoon();
    const onOnline = () => drainSoon();
    window.addEventListener("online", onOnline);
    const retry = window.setInterval(drainSoon, 30_000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.clearInterval(retry);
    };
  }, [accountId]);

  useEffect(() => startAnkiKnowledgeSync(lang), [lang]);

  // AuthGate owns Drive and audio settings across StrictMode remounts.
  useEffect(
    () => () => {
      resetAnkiKnowledgeStatus();
      clearRelistenCatalog();
      clearPageSnapshots();
    },
    [],
  );

  const routeEpisode = isEpisodeView(route) ? route : null;
  const [handoff] = useState(() => new PlaybackHandoff());
  const [dismissed, setDismissed] = useState<string | null>(null);
  const playerRoute =
    routeEpisode && routeEpisode.view !== "takes" ? routeEpisode : null;
  const routeIdentity = playerRoute && playerIdentity(playerRoute.episode);
  const ownerSnapshot = persistedOwner;
  const ownerIdentity = ownerSnapshot && playerIdentity(ownerSnapshot.episode);
  const refreshedEpisode =
    ownerSnapshot === null
      ? undefined
      : continuousQueue.find(
          (candidate) => playerIdentity(candidate) === ownerIdentity,
        );
  // Keep the player identity stable while taking current metadata from the
  // library. This updates stale saved durations without remounting playback.
  const candidateEpisode = refreshedEpisode ?? ownerSnapshot?.episode;
  const episodeContent = JSON.stringify(candidateEpisode);
  const stableEpisode = useMemo(() => candidateEpisode, [episodeContent]);
  const owner =
    ownerSnapshot === null
      ? null
      : refreshedEpisode === undefined
        ? ownerSnapshot
        : { ...ownerSnapshot, episode: stableEpisode! };
  useLayoutEffect(() => {
    if (dismissed && dismissed !== routeIdentity) setDismissed(null);
    if (!playerRoute || dismissed === routeIdentity || getNowPlaying(accountId))
      return;
    setNowPlaying(accountId, playerRoute.episode, {
      showKey: playerRoute.showKey,
      episodeQueue: playerRoute.episodeQueue,
      autoPlay: playerRoute.autoPlay,
    });
  }, [accountId, dismissed, playerRoute, routeIdentity]);
  useLayoutEffect(() => () => handoff.cancel(), [handoff]);

  const ownerOnScreen =
    ownerIdentity !== null && ownerIdentity === routeIdentity;
  const preview =
    playerRoute &&
    !ownerOnScreen &&
    (owner !== null || dismissed === routeIdentity)
      ? playerRoute
      : null;
  const readingDocumentOnScreen = isReadingDocument(route);
  const fullBleed = routeEpisode !== null || readingDocumentOnScreen;
  const shellVisible = routeEpisode === null && !readingDocumentOnScreen;

  const [host, mountHost] = useState<HTMLDivElement | null>(null);
  const [retained, retain] = useState<{
    route: Extract<typeof route, { page: "reading" }> & { bookId: string };
    lang: string;
  }>();
  const reader = isReadingDocument(route)
    ? route
    : !fullBleed && retained?.lang === lang
      ? retained.route
      : undefined;
  useEffect(() => {
    if (fullBleed || retained?.lang !== lang) retain(undefined);
  }, [fullBleed, lang, retained]);

  // Drive, saved audio and the daemon resolve independently. A partial list
  // containing only the current episode must not overwrite a known queue.
  const useLibraryQueue =
    owner !== null &&
    !(library.loading && (owner.episodeQueue?.length ?? 0) > 1) &&
    continuousQueue.some(
      (candidate) => playerIdentity(candidate) === ownerIdentity,
    );
  const ownerQueue =
    owner === null
      ? []
      : useLibraryQueue
        ? continuousQueue
        : (owner.episodeQueue ?? []);
  const ownerShowKey =
    owner === null
      ? undefined
      : useLibraryQueue
        ? continuousShowKey(continuousQueue, owner.episode)
        : owner.showKey;
  const nextEpisode =
    owner === null || (library.loading && ownerQueue.length < 2)
      ? undefined
      : nextContinuousEpisode(ownerQueue, owner.episode);
  const nextShowKey =
    nextEpisode === undefined
      ? undefined
      : continuousShowKey(ownerQueue, nextEpisode);
  const repeatsCurrent =
    owner !== null &&
    nextEpisode !== undefined &&
    playerIdentity(nextEpisode) === ownerIdentity;
  const ownerShowQueue =
    owner === null ? [] : currentShowPlaybackQueue(ownerQueue, owner.episode);
  const episodeNavigation = (
    episode: LibraryEpisode,
    showQueue: LibraryEpisode[],
    playbackQueue: LibraryEpisode[],
  ) => {
    const neighbors = episodeNeighbors(showQueue, episode);
    if (!neighbors || neighbors.total <= 1) return undefined;
    const step = (target: LibraryEpisode | undefined) =>
      target && {
        label: episodeLabel(target),
        open: () =>
          navigate({
            page: "relisten",
            episode: target,
            view: "player",
            showKey: continuousShowKey(playbackQueue, target),
            episodeQueue: playbackQueue,
          }),
      };
    return {
      position: neighbors.index + 1,
      total: neighbors.total,
      previous: step(neighbors.previous),
      next: step(neighbors.next),
    };
  };

  // An older saved player may carry only its original show's queue. As soon
  // as the library is available, upgrade it to the full circular queue so a
  // background completion never reaches a stale end-of-show boundary.
  useEffect(() => {
    if (owner === null || !useLibraryQueue || library.loading) return;
    // PlayerView may have advanced a pending completion in this same effect
    // pass. Never write the finished episode back over its successor.
    if (getNowPlaying(accountId) !== ownerSnapshot) return;
    setNowPlaying(accountId, owner.episode, {
      showKey: ownerShowKey,
      episodeQueue: ownerQueue,
      autoPlay: owner.autoPlay,
    });
  }, [
    accountId,
    ownerSnapshot,
    owner?.episode,
    owner?.autoPlay,
    useLibraryQueue,
    library.loading,
    ownerShowKey,
    ownerQueue,
  ]);

  const takeRevision =
    persistedOwner && playerIdentity(persistedOwner.episode) === ownerIdentity
      ? persistedOwner.takeRevision
      : undefined;
  const playerKey = (identity: string | null, revision = 0, auto = false) =>
    JSON.stringify([identity, revision, auto]);
  const player = owner !== null && (
    <PlayerView
      key={playerKey(ownerIdentity, takeRevision, owner.autoPlay === true)}
      episode={owner.episode}
      showKey={ownerShowKey}
      accountId={accountId}
      autoPlay={
        owner.autoPlay === true &&
        (!takeRevision || persistedOwner?.autoPlay === true)
      }
      takeRevision={takeRevision}
      handoff={handoff}
      covered={ownerOnScreen && routeEpisode?.view === "synthesis"}
      competingAudio={route.page === "review" || !!reader}
      minimized={!ownerOnScreen}
      hideCompactControls={!!reader}
      withSidebar={shellVisible}
      dockHost={host}
      onBack={goBack}
      onExpand={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "player",
          showKey: ownerShowKey,
          episodeQueue: ownerQueue,
        })
      }
      onDismiss={() => {
        handoff.cancel();
        if (routeIdentity) setDismissed(routeIdentity);
        clearNowPlaying(accountId);
      }}
      onSynthesis={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "synthesis",
          showKey: ownerShowKey,
          episodeQueue: ownerQueue,
        })
      }
      onTakes={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "takes",
          showKey: ownerShowKey,
          episodeQueue: ownerQueue,
        })
      }
      episodeNavigation={episodeNavigation(
        owner.episode,
        ownerShowQueue,
        ownerQueue,
      )}
      repeatOnEnded={repeatsCurrent}
      queueLoading={library.loading}
      nextEpisode={!repeatsCurrent ? nextEpisode : undefined}
      onEnded={
        nextEpisode && !repeatsCurrent
          ? () => {
              if (handoff.busy || reader || route.page === "review") return;
              const options = {
                showKey: nextShowKey,
                episodeQueue: ownerQueue,
                autoPlay: true,
              };
              setNowPlaying(accountId, nextEpisode, options);
              if (ownerOnScreen) {
                navigate({
                  page: "relisten",
                  episode: nextEpisode,
                  view: "player",
                  ...options,
                });
              }
            }
          : undefined
      }
    />
  );

  const previewQueue =
    preview &&
    continuousQueue.some(
      (candidate) => playerIdentity(candidate) === routeIdentity,
    )
      ? continuousQueue
      : (preview?.episodeQueue ?? []);
  const previewPlayer = preview && (
    <PlayerView
      key={playerKey(routeIdentity)}
      episode={preview.episode}
      showKey={preview.showKey}
      accountId={accountId}
      preview
      covered={preview.view === "synthesis"}
      footerInset={owner !== null}
      episodeNavigation={episodeNavigation(
        preview.episode,
        currentShowPlaybackQueue(previewQueue, preview.episode),
        previewQueue,
      )}
      handoff={handoff}
      onBack={goBack}
      onPlayRequest={() => {
        setDismissed(null);
        setNowPlaying(accountId, preview.episode, {
          showKey: preview.showKey,
          episodeQueue: preview.episodeQueue,
        });
      }}
      onSynthesis={() => navigate({ ...preview, view: "synthesis" })}
      onTakes={() => navigate({ ...preview, view: "takes" })}
    />
  );

  const pack = languagePacks && (
    <LanguagePack
      client={languagePacks}
      openExternal={openExternal}
      lang={lang}
      settings={route.page === "settings"}
    />
  );
  return (
    <div
      className={fullBleed ? "app" : "app-shell-host"}
      style={fullBleed ? undefined : { display: "contents" }}
    >
      {player}
      {previewPlayer}
      {shellVisible && (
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
                  onOpenShow={(showKey) =>
                    navigate({ page: "relisten", showKey })
                  }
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
            {route.page === "settings" && route.more && (
              <MorePage email={email} />
            )}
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
      )}
      {shellVisible && route.page !== "settings" && pack}
      {routeEpisode?.view === "synthesis" && (
        <SynthesisView
          episode={routeEpisode.episode}
          onBack={goBack}
          playerMinimized={owner !== null && !ownerOnScreen}
          handoff={handoff}
        />
      )}
      {routeEpisode?.view === "takes" && (
        <TakesView
          key={playerIdentity(routeEpisode.episode)}
          episode={routeEpisode.episode}
          withMiniPlayer={owner !== null}
          onBack={goBack}
          onChanged={() => {
            if (!signedIn.current) return;
            refreshNowPlayingAfterTakeChange(accountId, routeEpisode.episode);
            bumpLibrary();
          }}
        />
      )}
      {reader && (
        <PlaybackDock.Provider
          value={{
            host,
            hidden: !readingDocumentOnScreen,
            expand() {
              navigate(reader);
            },
            dismiss() {
              retain(undefined);
            },
            minimize() {
              retain({ route: reader, lang });
              goBack();
            },
          }}
        >
          <div
            hidden={!readingDocumentOnScreen}
            className="coast-playback-host"
          >
            <ReaderView
              key={reader.bookId}
              id={reader.bookId}
              fromShow={!!(reader.showKey || reader.pendingShow)}
              onBack={goBack}
            />
          </div>
        </PlaybackDock.Provider>
      )}
    </div>
  );
}

export default function App(props: Props) {
  return (
    <ShowLibraryProvider key={props.accountId}>
      <AppContent key={props.accountId} {...props} />
    </ShowLibraryProvider>
  );
}
