import { loadAudioSync } from "@ui/lib/audioSyncSettings";
import { configureArticleReader } from "@ui/lib/articleReader";
import { configureYouTubePreview } from "@ui/lib/youTubePreview";
import { learnerKey, observe } from "@ui/lib/localEvidence";
import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
import { sampleAudio } from "./sampleAudio";
import { fixtureSpeechModel } from "./fixtureSpeechModel";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../src/index.css";
import { api, daemonApi, drive, positions, queue } from "@ui/lib/instances";
import { useRoute, goBack } from "../../../packages/ui/src/lib/navigation";
import { readingReviewItem } from "@ui/lib/readingStudy";
import { ReadingAnkiQueue } from "@ui/lib/readingLocalTools";
import { ReadingRepository } from "@ui/lib/readingRepository";
import AssistantAccess from "@ui/views/AssistantAccess";
import { resetAppLang } from "@ui/lib/appLang";
import SaviApp from "@ui/App";
import { navigate } from "@ui/lib/navigation";
import ReadingPage, { useReadingLibraryState } from "@ui/views/ReadingPage";
import ReaderView from "../../../packages/ui/src/views/ReaderView";
import PlayerView from "@ui/views/PlayerView";
import SynthesisView from "@ui/views/SynthesisView";
import TakesView from "@ui/views/TakesView";
import AppShell from "../../../packages/ui/src/views/AppShell";
import { createReadingQaFixture } from "./readingFixture";
import type { ReadingQaRequest } from "./readingRequests";
import { serveReadingCoast } from "./serveReadingCoast";
import { serveReadingEpisodes } from "./serveReadingEpisodes";
import { serveReadingLibrary } from "./serveReadingLibrary";
import { serveReadingRecords } from "./serveReadingRecords";
import { serveReadingAssistance } from "./serveReadingAssistance";
import { serveReadingReview } from "./serveReadingReview";
const fixture = createReadingQaFixture();
if (new URLSearchParams(location.search).has("article")) {
  // Native QA also imports this page. Never fall back to a host's live fetch.
  // Only the browser test with request interception installs the transport.
  const { qaArticleRequest } = window as Window & {
    qaArticleRequest?: typeof fetch;
  };
  configureArticleReader(
    qaArticleRequest ??
      (async () =>
        Response.json({
          query: {
            pages: [
              {
                pageid: 11,
                ns: 0,
                title: "紙の月",
                extract: "月が昇った。風が吹いた。",
              },
            ],
          },
        })),
  );
}
if (new URLSearchParams(location.search).has("youtube"))
  configureYouTubePreview(true);
const {
  wordHistory,
  firstEncounter,
  fixtureOptions,
  wordDialog,
  showFixture,
  showEpisodes,
  ID,
  coastHome,
  coastListen,
  capturePreview,
} = fixture;
export const sampleFetch: typeof fetch = async (input, init) => {
  const { fixtureOptions } = fixture;
  if (
    fixtureOptions.has("studyOffline") &&
    /\/v2\/(dict|ai\/translate|ai\/chat|review\/card)/.test(String(input))
  )
    return new Response(JSON.stringify({ error: "Study services offline" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  const url = new URL(String(input), location.origin),
    path = url.pathname,
    body = typeof init?.body === "string" ? JSON.parse(init.body) : {},
    method = init?.method ?? "GET";
  const request: ReadingQaRequest = { url, path, body, method };
  const response =
    serveReadingCoast(fixture, request) ??
    serveReadingEpisodes(fixture, request) ??
    serveReadingLibrary(fixture, request) ??
    serveReadingRecords(fixture, request) ??
    serveReadingAssistance(fixture, request) ??
    serveReadingReview(fixture, request);
  if (response) return response;
  throw Error(`Unexpected synthetic API call: ${method} ${path}`);
};
api.setBaseUrl(location.origin);
api.setToken("dev:reading-qa");
resetAppLang("reading-qa", location.origin);
const practice = fixtureOptions.get("recallPractice");
if (practice === "before" || practice === "after") {
  const owner = learnerKey();
  const now = Date.now();
  if (practice === "before") {
    observe(owner, ["猫"], "reading", "again", now);
  } else {
    observe(owner, ["猫"], "reading", "good", now - 86_400_000);
    observe(owner, ["猫"], "reading", "good", now);
  }
  fixture.showSidecar.title = "Synthetic · " + "海辺の散歩道".repeat(12);
  fixture.items.push({
    id: "recall-example",
    lang: "ja",
    episodeId: "reading:" + ID + ":1",
    episodeTitle: "Practice book",
    lineText: "猫。",
    lineStartMs: 0,
    lineEndMs: 1000,
    focus: "猫",
    meaning: "cat",
    feedback: "already_known",
    state: "bookmark",
    kind: "bookmark",
    bookmarked: true,
    createdAtMs: now,
  });
}
if (fixtureOptions.has("legacyPosition")) {
  positions.setUser("reading-qa");
  localStorage.setItem("savi.pos:" + showEpisodes[0].id, "6000");
}
api.setFetchFn(sampleFetch);
if (fixtureOptions.has("pendingCalendar")) {
  const start = new Date().setHours(0, 0, 0, 0);
  void queue.enqueue("session", {
    id: "calendar-pending",
    kind: "listen",
    lang: "ja",
    startedAtMs: start,
    endedAtMs: start + 60000,
    engagedMs: 60000,
    tzOffsetMin: 0,
    createdAtMs: start + 60000,
  });
}
daemonApi.setBaseUrl(
  fixtureOptions.has("legacyCloud") || fixtureOptions.has("cloudCard")
    ? ""
    : location.origin,
);
daemonApi.setFetchFn(sampleFetch);
function App() {
  const route = useRoute();
  const [scrollPositions] = useState(() => new Map<string, number>());
  const [reportOpen, setReportOpen] = useState(false);
  const [choosingCapture, setChoosingCapture] = useState(false);
  const readingLibrary = useReadingLibraryState(route.page === "reading");
  if (
    fixtureOptions.has("assistantPilot") &&
    !(route.page === "reading" && route.bookId)
  )
    return <AssistantAccess lang="ja" />;
  if (wordDialog === "episode") {
    const episode = {
      ...showEpisodes[0],
      source: "daemon" as const,
      title: coastHome
        ? fixture.records[0].document.title
        : showEpisodes[0].title,
      takeCount: capturePreview
        ? fixture.captures.length
        : showEpisodes[0].takeCount,
    };
    if (reportOpen) {
      return (
        <SynthesisView episode={episode} onBack={() => setReportOpen(false)} />
      );
    }
    if (choosingCapture)
      return (
        <TakesView episode={episode} onBack={() => setChoosingCapture(false)} />
      );
    return (
      <PlayerView
        episode={episode}
        onEnded={() => sessionStorage.setItem("qa.episode-ended", "1")}
        onBack={goBack}
        onSynthesis={() => setReportOpen(true)}
        onTakes={capturePreview ? () => setChoosingCapture(true) : undefined}
      />
    );
  }
  if (fixtureOptions.has("coastAccount"))
    return (
      <SaviApp
        accountId="reading-qa"
        listening={
          fixtureOptions.has("coastDesktop")
            ? {
                enabled: false,
                busy: false,
                error: "",
                model: fixtureOptions.has("speechModel")
                  ? fixtureSpeechModel
                  : undefined,
                change: (enabled) =>
                  sessionStorage.setItem("qa.listen", String(enabled)),
              }
            : undefined
        }
        email="alex@example.test"
        openExternal={() => sessionStorage.setItem("qa.browser", "yes")}
        onSignOut={() => sessionStorage.setItem("qa.signedOut", "yes")}
      />
    );
  if (showFixture || fixtureOptions.has("library"))
    return <SaviApp accountId="reading-qa" />;
  return route.page === "reading" && route.bookId ? (
    <ReaderView
      id={route.bookId}
      fromShow={!!(route.showKey || route.pendingShow)}
      onBack={goBack}
    />
  ) : (
    <AppShell
      route={route.page === "reading" ? route : { page: "reading" }}
      scrollPositions={scrollPositions}
    >
      {/* Standalone harness exercises imports even while hidden in SaviApp. */}
      <ReadingPage {...readingLibrary} allowBookImport />
    </AppShell>
  );
}
if (showFixture || wordDialog) {
  const audio = fixtureOptions.has("slowAudio")
    ? new URL("../../mobile/public/qa-audio.m4a", import.meta.url).href
    : URL.createObjectURL(sampleAudio(12));
  daemonApi.audioUrl = () => audio;
  if (fixtureOptions.has("report")) {
    const media = new URL("../../mobile/public/qa-audio.m4a", import.meta.url)
      .href;
    daemonApi.recapAudioUrl = () => media;
    const raw = daemonApi.fetchRaw.bind(daemonApi);
    daemonApi.fetchRaw = async (url, init) =>
      url === media && init?.method === "HEAD"
        ? new Response(null, { status: 404 })
        : raw(url, init);
  }
  if (capturePreview) daemonApi.takeAudioUrl = () => audio;
}
if (
  showFixture &&
  location.pathname.startsWith("/qa/") &&
  !fixtureOptions.has("library")
) {
  navigate({ page: "reading" }, { replace: true });
}
if (fixtureOptions.has("inboxDrive")) {
  api.getDriveStatus = async () => ({
    connected: true,
    googleEmail: "synthetic@example.test",
    updatedAtMs: 123,
  });
  api.getDriveToken = async () => ({
    accessToken: "fixture",
    expiresAtMs: Date.now() + 3600000,
  });
  drive.setFetchFn((input, init) => {
    const url = new URL(String(input));
    return fetch("/qa/inbox-drive" + url.pathname + url.search, init);
  });
}
if (fixtureOptions.has("coastDrive")) {
  drive.checkFolderPath = async (path) =>
    path === "Soak" ? "available" : "missing";
  drive.ensureFolderPath = async (path) => "fixture-folder:" + path;
  drive.listSaviFiles = async () =>
    (["audio", "sidecar"] as const).map((kind) => ({
      id: kind,
      name: "episode." + kind,
      md5Checksum: "a".repeat(32),
      appProperties: {
        saviCaptureId: "one",
        saviEpisodeId: "one",
        saviType: kind,
      },
    }));
  void loadAudioSync(api);
}
// A saved link can still reach Discover while its tab is hidden.
if (fixtureOptions.has("savedPicks")) {
  navigate({ page: "media", picks: true }, { replace: true });
}
if (fixtureOptions.has("missingEpisode")) {
  void loadAudioSync(api);
  navigate(
    {
      page: "relisten",
      pendingEpisode: { token: "0123456789abcdef", view: "player" },
    },
    { replace: true },
  );
}
const repository = new ReadingRepository();
void repository
  .setAudio(ID, sampleAudio(coastHome ? 42 : coastListen ? 37 : 12))
  .then(async () => {
    if (fixtureOptions.has("comparePicks")) {
      for (const row of fixture.records) {
        await repository.open(row.document.id);
      }
    }
    if (
      fixtureOptions.has("plan") &&
      (fixtureOptions.has("assistantPilot") || fixtureOptions.has("practice"))
    ) {
      const { historyCache } = await import("@ui/lib/wordHistory");
      const history = historyCache(repository.cache, repository.scope, "ja");
      const now = Date.now();
      await history.save("同じ言葉", [
        { id: "review", kind: "rating", at: now - 60000, rating: 1 },
        { id: "lookup", kind: "lookup", at: now - 30000 },
      ]);
    }
    if (wordHistory) {
      const { recordLineCheck } = await import("@ui/lib/wordHistory");
      const word = { lang: "ja", focus: "同じ" };
      await recordLineCheck(
        { ...word, id: "book" },
        "read",
        firstEncounter + 120000,
        "reading",
        3,
      );
      await recordLineCheck(
        { ...word, id: "video-同じ:listening" },
        "hear",
        firstEncounter + 180000,
        "listening",
        1,
      );
    }
    if (fixtureOptions.has("findBookOffline")) {
      const { ReadingStudyCache } = await import("@ui/lib/readingStudyCache");
      const { readingContext } = await import("@ui/lib/readerAssistant");
      const cache = new ReadingStudyCache(repository);
      await cache.saveDictionary("ja-JP", "鉛筆", {
        lang: "ja",
        term: "鉛筆",
        entries: [
          {
            kanji: ["鉛筆"],
            readings: ["えんぴつ"],
            senses: [{ pos: [], glosses: ["pencil"] }],
          },
        ],
      });
      const doc = fixture.records[0].document;
      const key = JSON.stringify([
        "contextual-translation-v4",
        "reading:" + doc.id + ":54",
        54,
        {
          lang: doc.lang,
          sentence: doc.sentences[54].text,
          context: readingContext(doc.sentences, 54, false),
        },
      ]);
      await cache.saveTranslation("ja", "en", key, "Hold a pencil.");
    }
    if (fixtureOptions.has("findOffline")) {
      const { ReadingStudyCache } = await import("@ui/lib/readingStudyCache");
      const cache = new ReadingStudyCache(repository);
      await cache.saveTranslation(
        "ja",
        "en",
        "雨が止んだ。雨。",
        "The downpour stopped.",
      );
      await cache.saveTranslation("ja", "es", "猫。", "El gato.");
    }
    if (fixtureOptions.has("repeatCue")) {
      const { ReadingStudyCache } = await import("@ui/lib/readingStudyCache");
      const study = new ReadingStudyCache(repository);
      const regional = fixtureOptions.has("regionalHints");
      await study.saveDictionary(regional ? "ja-JP" : "ja", "言葉", {
        lang: "ja",
        term: "言葉",
        entries: [
          {
            kanji: ["言葉"],
            readings: ["ことば"],
            senses: [{ pos: [], glosses: ["word", "expression"] }],
          },
        ],
      });
      // A stale response under the wrong key must never produce a hint.
      if (regional)
        await study.saveDictionary("ja", "同じ", {
          lang: "ja",
          term: "屋根裏",
          entries: [
            {
              kanji: ["屋根裏"],
              readings: ["やねうら"],
              senses: [{ pos: [], glosses: ["attic"] }],
            },
          ],
        });
    }
    if (fixtureOptions.has("restoreV3Translation")) {
      const key = `account:${repository.scope}:reading-study-v1:translations`;
      const rows =
        await repository.cache.get<Array<{ key: string; value: string }>>(key);
      if (!rows?.length) throw Error("Expected a saved sentence");
      await repository.cache.put(
        key,
        rows.map((row) => ({
          key: row.key.replace(
            "contextual-translation-v4",
            "contextual-translation-v3",
          ),
          value: "Previous device translation.",
        })),
      );
    }
    // Older installs can already have an export queued when the app updates.
    if (fixtureOptions.has("pendingAnki")) {
      const item = readingReviewItem(fixture.records[0].document, 0, {
        text: "雨",
        lemma: "雨",
      });
      await new ReadingAnkiQueue(repository).prepare(
        item,
        "savi",
        "word",
        undefined,
        "あめ",
      );
    }
  })
  .then(async () => {
    if (fixtureOptions.has("mobileAnki")) {
      const { configureVocabularyImport } =
        await import("@ui/lib/vocabularySetup");
      const { readAnkiCollectionFile } =
        await import("../../mobile/src/ankiCollectionFile");
      configureVocabularyImport(readAnkiCollectionFile);
    }
    const root = createRoot(document.getElementById("root")!);
    if (fixtureOptions.has("coastDevice")) {
      const { default: Device } =
        await import("../../mobile/src/NativeCapturePanel");
      const { speechModels } = await import("../../mobile/src/speechModels");
      configureReadingTranscription({
        models: [...speechModels],
        description: "Audio stays on this device.",
        async transcribe() {
          throw Error("No speech engine in the device preview.");
        },
      });
      root.render(
        fixtureOptions.has("library") ? (
          <SaviApp
            accountId="reading-qa"
            mobile
            mobileCapture={(entry) => <Device owner="qa" entry={entry} />}
          />
        ) : (
          <Device owner="qa" />
        ),
      );
    } else root.render(<App />);
  });
