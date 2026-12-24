import { useEffect, useState } from "react";
import { PlaybackHandoff } from "./lib/playbackHandoff";
import {
  resetAnkiKnowledgeStatus,
  startAnkiKnowledgeSync,
} from "./lib/ankiKnowledge";
import { useAppLang } from "./lib/appLang";
import { resetAudioSync } from "./lib/audioSyncSettings";
import { drainSoon, drive } from "./lib/instances";
import { goBack, isEpisodeView, navigate, resetRoute, useRoute } from "./lib/navigation";
import { clearNowPlaying, setNowPlaying, useNowPlaying } from "./lib/nowPlaying";
import AppShell from "./views/AppShell";
import EpisodeList from "./views/EpisodeList";
import MediaPage from "./views/MediaPage";
import PlayerView from "./views/PlayerView";
import RelistenPage from "./views/RelistenPage";
import ReviewPage from "./views/ReviewPage";
import SettingsPage from "./views/SettingsPage";
import StatsPage from "./views/StatsPage";
import SynthesisView from "./views/SynthesisView";
import TakesView from "./views/TakesView";

interface Props {
  /** Optional sign-out action, surfaced on the settings page (hosts pass it;
   *  the standalone dev entry omits it). */
  onSignOut?(): void;
  /** Open a URL in the system browser (Drive OAuth consent). Desktop passes the
   *  Tauri opener; web omits it and the page falls back to window.open. */
  openExternal?(url: string): void;
}

export default function App({ onSignOut, openExternal }: Props = {}) {
  const route = useRoute();
  const lang = useAppLang();
  const playing = useNowPlaying();
  const [handoff] = useState(() => new PlaybackHandoff());
  const [dismissed, setDismissed] = useState<string | null>(null);

  // Drain anything queued from a previous offline session, and again
  // whenever connectivity returns.
  useEffect(() => {
    drainSoon();
    const onOnline = () => drainSoon();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  // Desktop-only in practice: daemonApi has no configured base URL on web.
  // Read AnkiConnect locally, upload only a compact study-evidence snapshot,
  // and retry after Anki or connectivity becomes available.
  useEffect(() => startAnkiKnowledgeSync(lang), [lang]);

  // The roaming audio-sync setting is loaded by <AuthGate> right after it sets
  // the auth token (loading here would race the token — see AuthGate). On
  // unmount (sign-out) drop the in-memory Drive token, reset the cached
  // setting, unload the persistent player (its unmount pauses the audio), and
  // return to the landing route so the next user doesn't open inside the
  // previous one's episode. The cloud row survives, so signing back in
  // restores the setting.
  useEffect(() => {
    return () => {
      drive.clearToken();
      resetAnkiKnowledgeStatus();
      resetAudioSync();
      clearNowPlaying();
      resetRoute();
    };
  }, []);

  // The episode ON SCREEN and the episode that OWNS THE AUDIO are different
  // things. Navigating a player (or its synthesis overlay) into view only
  // loads that episode into the persistent player when nothing is loaded yet;
  // while something else is playing, the newly opened episode is a PREVIEW
  // (transcript + controls, no audio claimed) and ownership transfers only
  // when ▶ is pressed on it. Opening an episode to read it must never stop
  // what you were listening to. Takes is excluded outright — an episode view
  // that does not imply playback.
  const routeEpisode = isEpisodeView(route) ? route : null;
  const routeWantsPlayer =
    routeEpisode !== null &&
    (routeEpisode.view === "player" || routeEpisode.view === "synthesis");
  // Dismissing the mini player while reading a preview is not a request
  // to download or start that preview.
  const stayPreview = dismissed === routeEpisode?.episode.id;
  useEffect(() => {
    if (!stayPreview || playing !== null) setDismissed(null);
    if (playing === null && routeEpisode && routeWantsPlayer && !stayPreview) {
      setNowPlaying(routeEpisode.episode, routeEpisode.showKey);
    }
  }, [playing, routeEpisode, routeWantsPlayer, stayPreview]);

  // The owner as rendered THIS frame: the store's, or — for the one render
  // before the effect above lands — the route's episode itself, so the first
  // open mounts the real player at once (keyed on the same id, so the store
  // catching up is not a remount) instead of flashing a preview first.
  const owner =
    playing ??
    (routeEpisode && routeWantsPlayer && !stayPreview
      ? { episode: routeEpisode.episode, showKey: routeEpisode.showKey }
      : null);
  const ownerOnScreen =
    owner !== null &&
    routeEpisode !== null &&
    routeWantsPlayer &&
    routeEpisode.episode.id === owner.episode.id;
  // A different episode's player view while the owner plays: preview it.
  const previewEpisode =
    routeEpisode !== null && routeWantsPlayer && !ownerOnScreen
      ? routeEpisode
      : null;

  // The persistent player (audio keeps playing when you leave — the move the
  // synthesis overlay always made, generalized to every route): mounted while
  // an episode is loaded, full-bleed on its own view, a mini bar everywhere
  // else. Both siblings use the episode ID so React preserves the audio
  // element that received the user's Play gesture during promotion.
  const player = owner !== null && (
    <PlayerView
      key={owner.episode.id}
      episode={owner.episode}
      showKey={owner.showKey}
      minimized={!ownerOnScreen}
      handoff={handoff}
      covered={ownerOnScreen && routeEpisode?.view === "synthesis"}
      withSidebar={routeEpisode === null}
      reviewActive={route.page === "review"}
      onBack={goBack}
      onExpand={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "player",
          showKey: owner.showKey,
        })
      }
      onDismiss={() => {
        setDismissed(previewEpisode?.episode.id ?? null);
        clearNowPlaying();
      }}
      onSynthesis={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "synthesis",
          showKey: owner.showKey,
        })
      }
      onTakes={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "takes",
          showKey: owner.showKey,
        })
      }
    />
  );

  const preview = previewEpisode !== null && (
    <PlayerView
      key={previewEpisode.episode.id}
      episode={previewEpisode.episode}
      showKey={previewEpisode.showKey}
      preview
      footerInset={owner !== null}
      handoff={handoff}
      covered={previewEpisode.view === "synthesis"}
      onPlayRequest={() =>
        setNowPlaying(previewEpisode.episode, previewEpisode.showKey)
      }
      onBack={goBack}
      onSynthesis={() =>
        navigate({
          page: "relisten",
          episode: previewEpisode.episode,
          view: "synthesis",
          showKey: previewEpisode.showKey,
        })
      }
      onTakes={() =>
        navigate({
          page: "relisten",
          episode: previewEpisode.episode,
          view: "takes",
          showKey: previewEpisode.showKey,
        })
      }
    />
  );

  // ONE stable return for every route. The wrapper div and the player's
  // child position in it never change, which is what keeps <PlayerView> — and
  // its <audio> element — MOUNTED across navigation. Two returns with the
  // player in different positions looked equivalent and wasn't: React tore
  // the player down at the route boundary, audio died on "back", and the
  // resume-position restore made it look almost right. The wrapper is `.app`
  // (the sizing context .screen needs) on episode views and display:contents
  // under the shell, where AppShell sizes itself.
  //
  // Episode drill-downs stay full-bleed with their own back affordance; the
  // player is outside <AppShell>'s ErrorBoundary on purpose — a page crash
  // must never unmount it mid-listen.
  return (
    <div
      className={routeEpisode ? "app" : undefined}
      style={routeEpisode ? undefined : { display: "contents" }}
    >
      {player}
      {preview}
      {routeEpisode?.view === "synthesis" && (
        <SynthesisView
          episode={routeEpisode.episode}
          onBack={goBack}
          playerMinimized={owner !== null && previewEpisode !== null}
          handoff={handoff}
        />
      )}
      {routeEpisode?.view === "takes" && (
        <TakesView episode={routeEpisode.episode} onBack={goBack} playerMinimized={playing !== null} />
      )}
      {routeEpisode === null && (
        // Remount the shell on a tab change to clear WKWebView's stale selected
        // state, while keeping the persistent player mounted outside it.
        <AppShell key={route.page} route={route} playerMinimized={playing !== null}>
      {route.page === "relisten" &&
        ("showKey" in route ? (
          <EpisodeList
            showKey={route.showKey}
            onBack={goBack}
            onOpen={(episode) =>
              navigate({ page: "relisten", episode, view: "player", showKey: route.showKey })
            }
            onOpenTakes={(episode) =>
              navigate({ page: "relisten", episode, view: "takes", showKey: route.showKey })
            }
          />
        ) : (
          <RelistenPage onOpenShow={(showKey) => navigate({ page: "relisten", showKey })} />
        ))}

      {route.page === "review" && <ReviewPage />}
      {route.page === "media" && <MediaPage tab={route.tab ?? "shows"} />}
      {route.page === "stats" && <StatsPage tab={route.tab ?? "time"} browse={route.browse} />}
      {route.page === "settings" && (
        <SettingsPage onSignOut={onSignOut} openExternal={openExternal} />
      )}
        </AppShell>
      )}
    </div>
  );
}
