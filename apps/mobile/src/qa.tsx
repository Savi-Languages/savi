import NativeAnkiImportDialog from "./NativeAnkiImportDialog";
import { nativeAnkiEvidence } from "./nativeAnkiEvidence";
import { configureAnkiKnowledgeReader } from "@ui/lib/ankiKnowledge";
import { capture, captureAvailable } from "./nativeCapture";
import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
import { nativeTranscription } from "./nativeTranscription";
import { configureAnkiFileExport } from "@ui/lib/ankiFileExport";
import { nativeAnkiExport } from "./nativeAnkiExport";
import ReviewView from "../../../packages/ui/src/views/ReviewView";
import { configureRecapHost } from "../../../packages/ui/src/lib/recapSource";
import PlayerView from "../../../packages/ui/src/views/PlayerView";
import SynthesisView from "../../../packages/ui/src/views/SynthesisView";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import { configureFileExport } from "../../../packages/ui/src/lib/fileExport";
import { nativeFileExport } from "./nativeFileExport";
import { configureSpeechHost } from "../../../packages/ui/src/lib/speech";
import { nativeSpeech } from "./nativeSpeech";
import { createRoot } from "react-dom/client";
import { useState, useEffect } from "react";
import "./style.css";
import { registerPlugin, Capacitor } from "@capacitor/core";
import { materializeAudio } from "./materializeAudio";
import { nativeAudio } from "./nativeAudio";
import { installNativeListening } from "./nativeListening";
import { configurePlaybackElement } from "@ui/lib/playbackElement";
import { configureReadingAudioStorage } from "@ui/lib/readingRepository";
import { mobileReadingAudioStorage } from "./readingAudioStorage";
import { configureHostAudio } from "../../../packages/ui/src/lib/audioSource";
import { Filesystem } from "@capacitor/filesystem";
import AppShell from "../../../packages/ui/src/views/AppShell";
import WatchingReview from "../../../packages/ui/src/views/WatchingReview";
import { api, daemonApi, queue } from "../../../packages/ui/src/lib/instances";
import NetflixImportSection from "@ui/views/NetflixImportSection";
import NetflixImportPreview from "@ui/views/NetflixImportPreview";
import TargetWordsPanel from "../../../packages/ui/src/views/TargetWordsPanel";
import type { NetflixPreviewRow } from "@ui/lib/netflixPreview";
import { createMobileQaFixture } from "./qaReviewFixture";
import type { MobileQaRequest } from "./qaReviewRequests";
import { serveMobileStudy } from "./serveMobileStudy";
import { serveMobileEpisodes } from "./serveMobileEpisodes";
import { serveMobileWatchReview } from "./serveMobileWatchReview";
import { CaptureChecks } from "./QaCaptureChecks";
import { NativeChecks } from "./QaNativeChecks";
configureAnkiKnowledgeReader(nativeAnkiEvidence);
configureReadingTranscription(nativeTranscription);
configureAnkiFileExport(nativeAnkiExport);
configureFileExport(nativeFileExport);
configureSpeechHost(nativeSpeech);
configurePlaybackElement(nativeAudio);
configureReadingAudioStorage(mobileReadingAudioStorage);
const fixture = await createMobileQaFixture();
const { identity, qaImportedSessions } = fixture;
const sampleFetch: typeof fetch = async (input, init) => {
  const path = new URL(String(input), location.origin).pathname;
  if (path === "/qa-audio.m4a") {
    const local =
      (globalThis as typeof globalThis & { CapacitorWebFetch?: typeof fetch })
        .CapacitorWebFetch ?? fetch;
    return local.call(globalThis, input, init);
  }
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  const request: MobileQaRequest = { input, init, path, body };
  const response =
    serveMobileStudy(fixture, request) ??
    serveMobileEpisodes(fixture, request) ??
    serveMobileWatchReview(fixture, request);
  if (response) return response;
  throw new Error(`Unexpected QA API call: ${init?.method ?? "GET"} ${path}`);
};
configureHostAudio({
  audio: async (episode) => {
    if (new URLSearchParams(location.search).has("sleepTimerQA")) {
      const { sleepTimerFixture } = await import("./sleepTimerFixture");
      const url = URL.createObjectURL(sleepTimerFixture());
      return { url, revoke: () => URL.revokeObjectURL(url) };
    }
    const url = new URL("/qa-audio.m4a", location.href);
    // Keep the bytes synthetic but make each episode a distinct media source.
    // The retained native player otherwise sees the same URL and cannot prove
    // that left/right episode navigation reloads audio.
    url.searchParams.set("episode", episode.id);
    return { url: url.href };
  },
  sidecar: async (episode) => ({
    title: episode.title,
    source: "qa",
    lang: "ja",
    spans: [],
    lines: [
      {
        index: 0,
        startMs: 2000,
        endMs: 3300,
        sourceStartMs: 852000,
        text: "弁護士の信用と秩序を",
      },
      {
        index: 1,
        startMs: 3400,
        endMs: 5000,
        sourceStartMs: 853400,
        text: "著しく低下させたんだぞ。",
      },
    ],
  }),
});
api.setBaseUrl(location.origin);
daemonApi.setBaseUrl(location.origin);
api.setToken("dev:mobile-qa");
if (captureAvailable) void capture.selectOwner({ owner: "dev:mobile-qa" });
api.setFetchFn(sampleFetch);
daemonApi.setFetchFn(sampleFetch);
let qaRecapUrl: string | null = null;
configureRecapHost({
  existing: async () =>
    qaRecapUrl ? { url: Capacitor.convertFileSrc(qaRecapUrl) } : null,
  build: async (_episode, segments) => {
    const blobUrl = URL.createObjectURL(
      await (await fetch("/qa-audio.m4a")).blob(),
    );
    const source = await materializeAudio(blobUrl);
    try {
      const media = registerPlugin<{
        buildReel(options: unknown): Promise<{ url: string }>;
      }>("SaviMedia");
      const result = await media.buildReel({ url: source.url, segments });
      if (qaRecapUrl)
        await Filesystem.deleteFile({ path: qaRecapUrl }).catch(() => {});
      qaRecapUrl = result.url;
      return { url: Capacitor.convertFileSrc(result.url) };
    } finally {
      await source.dispose();
      URL.revokeObjectURL(blobUrl);
    }
  },
});
function ImportHistoryCheck() {
  const [status, setStatus] = useState("");
  return (
    <>
      <button
        className="min-h-11"
        onClick={() =>
          void (async () => {
            await queue.drain(api, daemonApi);
            const sessions = [...qaImportedSessions.values()];
            const minutes =
              sessions.reduce((n, s) => n + s.engagedMs, 0) / 60000;
            setStatus(
              (sessions.length === 11 && minutes === 54 ? "PASS" : "FAIL") +
                `: ${minutes} imported minutes in ${sessions.length} ` +
                `unique chunks; QA memory only.`,
            );
          })().catch((e) => setStatus(String(e)))
        }
      >
        Check imported runtime
      </button>
      <p role="status">{status}</p>
    </>
  );
}
function ImportPreviewSample() {
  const [rows, setRows] = useState<NetflixPreviewRow[]>(
    [1, 2].map((n) => ({
      row: {
        title: `Antihero: Season 1: Episode ${n}`,
        date: "2026-09-01",
        ordinal: 0,
        line: n + 1,
      },
      identity: { ...identity, episode: n, runtimeMinutes: null },
      status: "needs-runtime",
    })),
  );
  return (
    <NetflixImportPreview
      rows={rows}
      busy={false}
      onMatch={() => {}}
      onRuntime={(index, minutes) =>
        setRows((old) =>
          old.map((r, i) =>
            i === index
              ? {
                  ...r,
                  status: "ready",
                  identity: { ...r.identity!, runtimeMinutes: minutes },
                }
              : r,
          ),
        )
      }
      onRuntimeBatch={(indices, minutes) =>
        setRows((old) =>
          old.map((r, i) =>
            indices.includes(i)
              ? {
                  ...r,
                  status: "ready",
                  identity: { ...r.identity!, runtimeMinutes: minutes },
                }
              : r,
          ),
        )
      }
      onSkip={(index, skip) =>
        setRows((old) => old.map((r, i) => (i === index ? { ...r, skip } : r)))
      }
      onOverrideCapture={() => {}}
    />
  );
}
const sampleEpisodes = [1, 2, 3].map(
  (number) =>
    ({
      id: `sample-synced-${number}`,
      title: `S01E0${number} Episode ${number}`,
      lang: "ja",
      source: "drive",
      lineCount: 2,
      durationMs: 30000,
      takeCount: 1,
      captureId: `qa-only-${number}`,
      drive: { audioFileId: "qa-only", sidecarFileId: "qa-only" },
    }) as LibraryEpisode,
);
function PlayerSample() {
  const [accountReady, setAccountReady] = useState(false);
  useEffect(() => {
    void import("./playbackAccount")
      .then((m) => m.selectPlaybackAccount("mobile-qa"))
      .then(() => setAccountReady(true));
  }, []);
  useEffect(() => {
    if (accountReady) return installNativeListening("mobile-qa");
  }, [accountReady]);
  const [synthesis, setSynthesis] = useState(false);
  const [index, setIndex] = useState(1);
  const [autoPlay, setAutoPlay] = useState(false);
  const episode = sampleEpisodes[index];
  const nextEpisode =
    index < sampleEpisodes.length - 1 ? sampleEpisodes[index + 1] : undefined;
  if (!accountReady) return <p>Preparing isolated playback…</p>;
  return synthesis ? (
    <SynthesisView episode={episode} onBack={() => setSynthesis(false)} />
  ) : (
    <PlayerView
      key={episode.id}
      episode={episode}
      accountId="mobile-qa"
      nextEpisode={nextEpisode}
      autoPlay={autoPlay}
      onEnded={
        nextEpisode
          ? () => {
              setAutoPlay(true);
              setIndex(index + 1);
            }
          : undefined
      }
      onBack={() => location.reload()}
      onSynthesis={() => setSynthesis(true)}
      episodeNavigation={{
        position: index + 1,
        total: sampleEpisodes.length,
        previous:
          index > 0
            ? {
                label: sampleEpisodes[index - 1].title,
                open: () => setIndex(index - 1),
              }
            : undefined,
        next:
          index < sampleEpisodes.length - 1
            ? {
                label: sampleEpisodes[index + 1].title,
                open: () => setIndex(index + 1),
              }
            : undefined,
      }}
    />
  );
}
function QAShell() {
  const [tab, setTab] = useState(
    new URLSearchParams(location.search).has("sleepTimerQA")
      ? "player"
      : "review",
  );
  return (
    <>
      <div className="qa-toolbar">
        <strong>Savi QA</strong>
        <button
          aria-label="Open Stats display QA"
          onClick={() => {
            location.href = "/?statsQA=1";
          }}
        >
          stats
        </button>
        <button
          onClick={() => {
            location.href = "/?downloadsQA=1";
          }}
        >
          downloads
        </button>
        <button
          aria-label="Open reading QA"
          onClick={() => {
            location.href = "/?readingQA=1";
          }}
        >
          reading
        </button>
          <button
            aria-label="Open inbox QA library"
            onClick={() => {
              location.href = "/?readingQA=1&library&shows";
            }}
          >
            inbox
          </button>
        {[
          "review",
          "native",
          "capture",
          "import",
          "targets",
          "player",
          "SRS",
        ].map((t) => (
          <button key={t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === "player" ? (
        <div className="app">
          <PlayerSample />
        </div>
      ) : (
        <AppShell route={{ page: "review" }}>
          {tab === "capture" ? (
            <CaptureChecks />
          ) : tab === "SRS" ? (
            <ReviewView embedded />
          ) : tab === "native" ? (
            <NativeChecks base={fixture.base} />
          ) : tab === "import" ? (
            <div className="p-3">
              <NetflixImportSection />
              <ImportHistoryCheck />
              <ImportPreviewSample />
            </div>
          ) : tab === "targets" ? (
            <TargetWordsPanel
              source="sample-targets"
              title="Sample show"
              lang="ja"
            />
          ) : (
            <WatchingReview onBack={() => location.reload()} />
          )}
        </AppShell>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <>
    <NativeAnkiImportDialog owner="dev:mobile-qa" />
    <QAShell />
  </>,
);
