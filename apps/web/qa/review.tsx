import { installFixtureVoice } from "./syntheticVoice";
import { NetflixImportSection } from "@savi/ui";
import { createPortal } from "react-dom";
import { CompactPlayer } from "../../../packages/ui/src/views/MiniPlayer";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../src/index.css";
import AppShell from "../../../packages/ui/src/views/AppShell";
import WatchingReview from "../../../packages/ui/src/views/WatchingReview";
import ReviewPage from "../../../packages/ui/src/views/ReviewPage";
import SavedPassages from "../../../packages/ui/src/views/SavedPassages";
import PlayerView from "../../../packages/ui/src/views/PlayerView";
import SynthesisView from "../../../packages/ui/src/views/SynthesisView";
import { PlaybackHandoff } from "../../../packages/ui/src/lib/playbackHandoff";
import { navigate } from "../../../packages/ui/src/lib/navigation";
import SaviApp from "../../../packages/ui/src/App";
import {
  episodeKey,
  type LibraryEpisode,
} from "../../../packages/ui/src/lib/driveLibrary";
import {
  api,
  daemonApi,
  positions,
} from "../../../packages/ui/src/lib/instances";
import { setNowPlaying } from "../../../packages/ui/src/lib/nowPlaying";
import EpisodeList from "../../../packages/ui/src/views/EpisodeList";
import ConsentScreen from "../../../packages/ui/src/auth/ConsentScreen";
import { sampleAudio } from "./sampleAudio";
import TargetWordsPanel from "../../../packages/ui/src/views/TargetWordsPanel";
import ChatComposer from "../../../packages/ui/src/views/chat/ChatComposer";
import SceneDebrief from "../../../packages/ui/src/views/chat/SceneDebrief";
import type { SceneState } from "../../../packages/ui/src/lib/chat/types";
import { configureHostAudio } from "../../../packages/ui/src/lib/audioSource";
import { createReviewQaFixture } from "./reviewFixture";
import type { ReviewQaRequest } from "./reviewRequests";
import { serveReviewSettings } from "./serveReviewSettings";
import { serveReviewEpisodeMedia } from "./serveReviewEpisodeMedia";
import { serveReviewCollection } from "./serveReviewCollection";
import { serveReviewStudy } from "./serveReviewStudy";
import { playerLines as makePlayerLines } from "./reviewPlayerLines";
import { ImportPreviewSample } from "./ReviewImportPreviewSample";
const fixture = await createReviewQaFixture();
const { pipelineQa, continuousEpisodes, flashcardLibrary, flashcardCue, line } =
  fixture;
const playerLines = (timer: boolean, passages?: boolean) =>
  makePlayerLines(fixture, params, timer, passages);
const sampleFetch: typeof fetch = async (input, init) => {
  const { respond, identity, largeShelf } = fixture;
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  const historyPreview = location.search.includes("surface=history");
  if (historyPreview && path === "/v2/shows/search")
    return respond({ results: [{ ...identity, title: "海辺の手紙" }] });
  if (historyPreview && path === "/v2/shows/1/season/1")
    return respond({
      season: {
        episodes: [1, 2].map((n) => ({
          episodeNumber: n,
          name: "夕暮れの灯台",
          runtimeMinutes: 24,
        })),
      },
    });
  const slowSetup = new URLSearchParams(location.search).has("slowSetup");
  if (slowSetup && (path === "/v2/settings" || init?.method === "HEAD"))
    await new Promise((resolve) => setTimeout(resolve, 900));
  if (largeShelf)
    window.dispatchEvent(
      new CustomEvent("qa:review-request", { detail: path + url.search }),
    );
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  const request: ReviewQaRequest = {
    url,
    path,
    init,
    body,
    slowSetup,
    get surface() {
      return surface;
    },
    get timerFixture() {
      return timerFixture;
    },
    get passageFixture() {
      return passageFixture;
    },
    get playerLines() {
      return playerLines;
    },
    get qaSession() {
      return qaSession;
    },
  };
  const response =
    serveReviewSettings(fixture, request) ??
    serveReviewEpisodeMedia(fixture, request) ??
    serveReviewCollection(fixture, request) ??
    serveReviewStudy(fixture, request);
  if (response) return response;
  throw new Error(`Unexpected QA API call: ${init?.method ?? "GET"} ${path}`);
};
api.setBaseUrl(location.origin);
daemonApi.setBaseUrl(location.origin);
// This fixture bypasses desktop trust provisioning. Issue the same session
// to both clients so that a queued listen has to pass the real owner gate.
const qaClaims = {
  sub: "qa-account",
  exp: Math.floor(Date.now() / 1000) + 3600,
};
const qaSession = `x.${btoa(JSON.stringify(qaClaims))}.x`;
api.setToken(pipelineQa ? "dev:review-qa" : qaSession);
daemonApi.setAccountToken(qaSession);
// The fixture bypasses AuthGate, which selects the signed-in storage scope.
positions.setUser(pipelineQa ? "review-qa" : "qa-account");
api.setFetchFn(sampleFetch);
daemonApi.setFetchFn(sampleFetch);
const playerAudioUrl = new URL(
  "../../mobile/public/qa-audio.m4a",
  import.meta.url,
).href;
// The API and host sidecar must agree on line starts for keyboard seeks.
configureHostAudio({
  audio: async (episode) => ({
    url:
      episode.id === "sample-ep2" && (timerFixture || passageFixture)
        ? daemonApi.audioUrl(episode.id)
        : `${playerAudioUrl}?episode=${encodeURIComponent(episode.id)}`,
  }),
  sidecar: async (episode) => ({
    title: episode.title,
    source: "sample",
    lang: "ja",
    spans: [],
    lines:
      flashcardLibrary && episode.id.startsWith("flashcard-")
        ? [flashcardCue(episode)]
        : episode.id === "sample-current"
          ? Array.from({ length: 25 }, (_, index) => ({
              index,
              startMs: index * 1200,
              endMs: (index + 1) * 1200,
              sourceStartMs: index * 1200,
              text: index === 10 ? line : `字幕 ${index + 1}`,
            }))
          : episode.id.startsWith("continuous-")
            ? [
                {
                  index: 0,
                  startMs: 0,
                  endMs: 30000,
                  sourceStartMs: 0,
                  text: line,
                },
              ]
            : playerLines(
                timerFixture &&
                  (episode.id === "sample-ep2" ||
                    episode.id === "sample-preview"),
                passageFixture && episode.id === "sample-ep2",
              ),
  }),
});
const params = new URLSearchParams(location.search);
const surface = params.get("surface");

if (surface === "menu" && !params.has("missingVoice")) installFixtureVoice();
const port = Number(params.get("timer-fixture"));
const timerFixture = surface === "player" && port > 0 && port < 65536;
const passageFixture = ["cueEffects", "cueGaps", "grouped", "longPlayer"].some(
  (key) => params.has(key),
);
if (surface === "player") {
  if (timerFixture) {
    daemonApi.audioUrl = () => `http://127.0.0.1:${port}/timer.wav`;
  } else {
    const audio = URL.createObjectURL(sampleAudio(30));
    daemonApi.audioUrl = () => audio;
  }
}

/** The scene from the bug report: ended, words met, nothing produced. */
const debriefScene = {
  id: "qa-scene",
  lang: "es",
  brief: {
    title: "Buying Tools for a DIY House",
    goal:
      "You purchase the necessary tools and materials to start building a " +
      "simple wooden frame.",
    setting: "",
    opening: "",
    cast: [],
    beats: [],
    targets: [],
    lexicon: ["clavar", "herramienta", "precio"],
  },
  transcript: [],
  coverage: {
    lexicon: ["clavar", "herramienta", "precio"],
    surfaced: { clavar: "npc", herramienta: "npc", precio: "npc" },
  },
} as unknown as SceneState;
const playerEpisode: LibraryEpisode = {
  id: "sample-ep2",
  title: "S01E02 Episode 2",
  lang: "ja",
  lineCount: 2,
  durationMs: timerFixture || passageFixture ? 30000 : 5000,
  takeCount: 2,
  show: "Antihero",
  createdAtMs: 1,
  source: "daemon",
};
const playerEpisodes: LibraryEpisode[] = [1, 2, 3].map((number) => ({
  ...playerEpisode,
  id: `sample-ep${number}`,
  title: `S01E0${number} Episode ${number}`,
  createdAtMs: number,
}));
function PlayerSample() {
  const [index, setIndex] = useState(1);
  const episode = playerEpisodes[index];
  return (
    <PlayerView
      key={episode.id}
      episode={episode}
      onBack={() => location.reload()}
      onSynthesis={() => {}}
      onTakes={() => {}}
      episodeNavigation={{
        position: index + 1,
        total: playerEpisodes.length,
        previous:
          index > 0
            ? {
                label: playerEpisodes[index - 1].title,
                open: () => setIndex(index - 1),
              }
            : undefined,
        next:
          index < playerEpisodes.length - 1
            ? {
                label: playerEpisodes[index + 1].title,
                open: () => setIndex(index + 1),
              }
            : undefined,
      }}
    />
  );
}
function ReaderPlayerOwnershipSample() {
  return (
    <div className="screen">
      <PlayerView
        episode={playerEpisode}
        minimized
        hideCompactControls
        onBack={() => {}}
        onSynthesis={() => {}}
      />
      <main className="transcript">Reading document owns this surface.</main>
      <footer className="reading-audio-bar" data-testid="reading-audio-owner">
        Reading playback
      </footer>
    </div>
  );
}

const previewEpisode = {
  ...playerEpisode,
  id: "sample-preview",
  title: "Synthetic preview",
};

function TakeoverSample() {
  const [handoff] = useState(() => new PlaybackHandoff());
  const [view, setView] = useState<"first" | "preview" | "report" | "second">(
    "first",
  );
  return (
    <div className="app">
      {view === "first" && (
        <button onClick={() => setView("preview")}>Open preview</button>
      )}
      {view !== "second" && (
        <PlayerView
          key="first"
          episode={playerEpisode}
          minimized={view !== "first"}
          handoff={handoff}
          onBack={() => {}}
          onExpand={() => setView("first")}
          onSynthesis={() => {}}
        />
      )}
      {view !== "first" && (
        <PlayerView
          key="second"
          episode={previewEpisode}
          preview={view !== "second"}
          covered={view === "report"}
          footerInset={view === "preview"}
          handoff={handoff}
          onBack={() => setView("first")}
          onSynthesis={() => setView("report")}
          onPlayRequest={() => setView("second")}
        />
      )}
      {view === "report" && (
        <SynthesisView
          episode={previewEpisode}
          onBack={() => setView("preview")}
          playerMinimized
          handoff={handoff}
        />
      )}
    </div>
  );
}

const currentEpisode: LibraryEpisode = {
  ...playerEpisode,
  id: "sample-current",
  title: "The episode that stays",
  durationMs: 30261,
  takeCount: 1,
};
const currentAudioSeed = new URLSearchParams(location.search).get("seed");
if (surface === "current-audio" && currentAudioSeed !== null) {
  setNowPlaying("qa-account", currentEpisode, {
    showKey: "sample-show",
    episodeQueue: [currentEpisode],
  });
  positions.save(
    episodeKey(currentEpisode),
    currentAudioSeed === "1" ? 12500 : 0,
    currentEpisode.durationMs,
    { localOnly: true },
  );
  // Reproduce mobile startup: the durable owner is already known while the
  // ambient API token can still change. Player resume must stay pinned to the
  // App account instead of switching storage namespaces underneath it.
  // Only the initial resume case races startup. The separate tracking
  // case plays after sign-in completes and must persist under qa-account.
  if (currentAudioSeed === "1") {
    api.setToken(`x.${btoa(JSON.stringify({ sub: "startup-token-race" }))}.x`);
  }
}
if (
  surface === "continuous-audio" &&
  new URLSearchParams(location.search).has("seed")
) {
  // Deliberately seed the old show-only queue. App must upgrade it from the
  // live library before this finale ends, then cross into the next show.
  setNowPlaying("qa-account", continuousEpisodes[1], {
    showKey: "show-one",
    episodeQueue: continuousEpisodes.slice(0, 2),
  });
}
if (surface === "takes") {
  navigate(
    { page: "relisten", episode: playerEpisode, view: "player" },
    { replace: true },
  );
}
function ReviewDockFixture() {
  const [host, mountHost] = useState<HTMLDivElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [closed, dismiss] = useState(false);
  return (
    <AppShell route={{ page: "review" }} mountHost={mountHost}>
      <WatchingReview onBack={() => location.reload()} />
      {host &&
        !closed &&
        createPortal(
          <CompactPlayer
            title="海辺の手紙"
            playing={playing}
            toggle={() => setPlaying((p) => !p)}
            dismiss={() => dismiss(true)}
          />,
          host,
        )}
    </AppShell>
  );
}

createRoot(document.getElementById("root")!).render(
  params.has("reviewDock") ? (
    <ReviewDockFixture />
  ) : surface === "consent" ? (
    <ConsentScreen onDecline={() => {}} />
  ) : surface === "current-audio" ||
    surface === "continuous-audio" ||
    surface === "takes" ? (
    <SaviApp accountId="qa-account" />
  ) : surface === "reader-player-ownership" ? (
    <ReaderPlayerOwnershipSample />
  ) : surface === "player" ? (
    params.has("takeover") ? (
      <TakeoverSample />
    ) : (
      <PlayerSample />
    )
  ) : (
    <AppShell
      route={{
        page:
          surface === "episodes"
            ? "relisten"
            : surface === "import"
              ? "settings"
              : "review",
      }}
    >
      {surface === "episodes" ? (
        <EpisodeList onOpen={() => {}} onOpenTakes={() => {}} />
      ) : surface === "menu" ? (
        <ReviewPage />
      ) : surface === "savedDetails" ? (
        <SavedPassages />
      ) : surface === "history" ? (
        <ImportPreviewSample identity={fixture.identity} surface={surface} />
      ) : surface === "import" ? (
        <div className="mx-auto flex max-w-4xl flex-col gap-4 p-3">
          <NetflixImportSection />
          <ImportPreviewSample identity={fixture.identity} surface={surface} />
        </div>
      ) : surface === "composer" ? (
        <div className="mx-auto max-w-4xl p-3">
          <ChatComposer
            lang="es"
            busy={false}
            sttAvailable
            speakByDefault
            onAct={() => {}}
            onAskHow={() => {}}
            onSttUnavailable={() => {}}
          />
        </div>
      ) : surface === "debrief" ? (
        <div className="mx-auto max-w-4xl p-3">
          <SceneDebrief
            scene={debriefScene}
            ending={{ outcome: "abandoned" }}
            targetLangName="Spanish"
            narrationLangName="English"
            busy={false}
            onKeepGoing={() => {}}
            onNewScene={() => {}}
          />
        </div>
      ) : surface === "targets" ? (
        <div className="mx-auto max-w-4xl p-3">
          <TargetWordsPanel
            source="sample-targets"
            title="Antihero: Season 1: Episode 2"
            lang="ja"
          />
        </div>
      ) : (
        <WatchingReview onBack={() => location.reload()} />
      )}
    </AppShell>
  ),
);
