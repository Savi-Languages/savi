import { readingCaption } from "./library/readingCaption";
import { LoadingMark } from "./LoadingLabel";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import { readingPercent } from "../lib/reading";
import { languageLabel } from "./languageLabel";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import { useAppLang } from "../lib/appLang";
import { latestEpisodeReadings } from "../lib/episodeReading";
import { matchesLanguage } from "../lib/languageTag";
import { navigate } from "../lib/navigation";
import type { ReadingSummary } from "../lib/reading";
import { inProgress, shelfProgress } from "./ReadingPage";
import { useEffect, useState } from "react";
import { Home } from "./studio/Home";
import { api } from "../lib/instances";
import LibrarySearch from "./LibrarySearch";
import ReadingDialog from "./ReadingDialog";
import CoastPage from "./CoastPage";
import "../coast/home.css";
export function homeTitles(books: ReadingSummary[], lang: string) {
  return latestEpisodeReadings(books)
    .filter(
      (b) =>
        matchesLanguage(b.lang, lang) &&
        !b.progress.archived &&
        !b.progress.finished,
    )
    .sort(
      (a, b) =>
        Number(inProgress(b)) - Number(inProgress(a)) ||
        (b.progress.lastReadAtMs ?? b.updatedAtMs) -
          (a.progress.lastReadAtMs ?? a.updatedAtMs),
    )
    .slice(0, 4);
}

function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
function entry(b: ReadingSummary) {
  return {
    ...readingCaption(b),
    source: b.source,
    time: b.durationMs ? clock(b.durationMs) : shelfProgress(b),
  };
}
export default function HomePage() {
  const lang = useAppLang();
  const { books, error } = useReadingSummaries();
  const [find, setFind] = useState(false);
  const [minutes, setMinutes] = usePageSnapshot<number | undefined>(
    "minutes:" + lang + new Date().toDateString(),
    undefined,
  );
  useEffect(() => {
    let active = true;

    const now = new Date();
    void api
      .engagementStats({
        lang,
        toMs: now.getTime(),
        fromMs: now.setHours(0, 0, 0, 0),
      })
      .then(({ totals }) => {
        if (active)
          setMinutes(Math.round((totals.listenMs + totals.relistenMs) / 60000));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [lang]);
  const [ready, setReady] = usePageSnapshot<string | undefined>(
    "ready:" + lang,
    undefined,
  );
  useEffect(() => {
    let active = true;

    void api
      .getReviewOverview(lang)
      .then(({ backlogSize: n }) => {
        if (active && Number.isFinite(n))
          setReady(
            n <= 0
              ? "All caught up"
              : n === 1
                ? "1 card ready"
                : n.toLocaleString() + " cards ready",
          );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [lang]);
  const [first, ...next] = homeTitles(books ?? [], lang);
  function open(book?: ReadingSummary) {
    if (book) navigate({ page: "reading", bookId: book.id });
    else navigate({ page: "relisten" });
  }
  const resume = first
    ? {
        ...entry(first),
        label: inProgress(first) ? "Continue reading" : "Start reading",
        progress: readingPercent(first),
        time: first.durationMs
          ? clock(first.progress.audioMs) + " / " + clock(first.durationMs)
          : shelfProgress(first),
      }
    : {
        cover:
          !books && !error ? (
            <span className="soak-library-wait">
              <LoadingMark />
            </span>
          ) : undefined,
        label: "Library",
        progress: 0,
        time: "",
        title: error
          ? "Recent titles unavailable"
          : books
            ? "Find something to read"
            : "Loading your library…",
        series: error ? "Open Library" : "Browse shows and books",
      };
  return (
    <>
      <CoastPage
        page="home"
        onCommand={(action) => {
          if (action === "go:find") setFind(true);
          if (action === "resumeEpisode:0") open(first);
          if (action.startsWith("next:")) open(next[Number(action.slice(5))]);
          if (action === "root:home")
            document
              .querySelector(".coast-studio")
              ?.shadowRoot?.querySelector(".scroll")
              ?.scrollTo(0, 0);
        }}
      >
        <Home
          state={
            first ? "ready" : error ? "error" : books ? "empty" : "loading"
          }
          minutes={minutes}
          data={{
            language: languageLabel(lang),
            lang,
            resume,
            next: next.map(entry),
            ready: ready ?? "",
          }}
        />
      </CoastPage>
      {find && (
        <ReadingDialog title="Search" onClose={() => setFind(false)}>
          <LibrarySearch close={() => setFind(false)} />
        </ReadingDialog>
      )}
    </>
  );
}
